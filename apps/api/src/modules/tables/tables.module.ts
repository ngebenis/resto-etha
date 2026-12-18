import { Body, Controller, Get, HttpCode, Injectable, Module, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { PoolClient } from 'pg';
import { TABLE_SHAPE, TableShape, WS_EVENTS } from '@resto/shared';
import { AuditService } from '../../common/audit.service';
import { badRequest, conflict, notFound } from '../../common/errors';
import { EventsGateway } from '../../common/events.gateway';
import { Actor, CurrentActor, RequirePermissions } from '../../common/request-context';
import { DbService } from '../../db/db.service';

class LayoutItemDto {
  @IsUUID() id!: string;
  @IsInt() @Min(0) @Max(5000) positionX!: number;
  @IsInt() @Min(0) @Max(5000) positionY!: number;
  @IsInt() @Min(40) @Max(400) width!: number;
  @IsInt() @Min(40) @Max(400) height!: number;
  @IsIn(TABLE_SHAPE as unknown as string[]) shape!: TableShape;
}
class SaveLayoutDto {
  @IsInt() @Min(1) baseRevision!: number;
  @IsArray() @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => LayoutItemDto) tables!: LayoutItemDto[];
}
class CreateTableDto {
  @IsInt() @Min(1) @Max(9999) tableNumber!: number;
  /** Label tampil (mis. "2A", "1T"). Kosong = nomor meja. Unik per toko. */
  @IsOptional() @IsString() @MinLength(1) @MaxLength(12) label?: string;
  @IsUUID() areaId!: string;
  @IsOptional() @IsString() @MaxLength(60) name?: string;
  @IsOptional() @IsInt() @Min(1) @Max(100) capacity?: number;
  @IsOptional() @IsIn(TABLE_SHAPE as unknown as string[]) shape?: TableShape;
}
class PatchTableDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(12) label?: string;
  @IsOptional() @IsString() @MaxLength(60) name?: string;
  @IsOptional() @IsInt() @Min(1) @Max(100) capacity?: number;
  @IsOptional() @IsUUID() areaId?: string;
}

class CreateAreaDto {
  @IsString() @MinLength(1) @MaxLength(60) name!: string;
}
class PatchAreaDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(60) name?: string;
  @IsOptional() @IsInt() @Min(0) @Max(1000) sortOrder?: number;
}

const AREA_SQL = `
  SELECT a.id, a.name, a.sort_order AS "sortOrder", a.is_active AS "isActive",
         (SELECT count(*) FROM dining_tables t WHERE t.area_id = a.id)::int AS "tableCount",
         (SELECT count(*) FROM dining_tables t WHERE t.area_id = a.id AND t.status <> 'DISABLED')::int AS "activeTableCount"
    FROM dining_areas a WHERE a.store_id = $1`;

const TABLE_SQL = `
  SELECT t.id, t.table_number AS "tableNumber", t.table_label AS "tableLabel", t.name, t.area_id AS "areaId", t.capacity, t.shape,
         t.position_x AS "positionX", t.position_y AS "positionY", t.width, t.height, t.status,
         t.layout_version AS "layoutVersion",
         ao.id AS "activeOrderId", COALESCE(ao.total_all, NULL) AS "activeOrderTotal", COALESCE(ao.n, 0)::int AS "activeOrderCount"
    FROM dining_tables t
    LEFT JOIN LATERAL (SELECT (array_agg(o.id ORDER BY o.created_at, o.id))[1] AS id, sum(o.total) AS total_all, count(*) AS n
                         FROM orders o WHERE o.table_id = t.id AND o.status IN ('OPEN','WAITING_PAYMENT')) ao ON ao.n > 0
   WHERE t.store_id = $1`;

@Injectable()
export class TablesService {
  constructor(private readonly db: DbService, private readonly audit: AuditService, private readonly ws: EventsGateway) {}

  async list(storeId: string) {
    return (await this.db.query(`${TABLE_SQL} ORDER BY t.table_number`, [storeId])).rows;
  }

  async layout(storeId: string) {
    const [store, areas, tables] = await Promise.all([
      this.db.query<{ layout_revision: number }>('SELECT layout_revision FROM stores WHERE id=$1', [storeId]),
      this.db.query('SELECT id, name FROM dining_areas WHERE store_id=$1 AND is_active ORDER BY sort_order, name', [storeId]),
      this.list(storeId),
    ]);
    return { revision: store.rows[0].layout_revision, areas: areas.rows, tables };
  }

  private async bumpRevision(c: PoolClient, storeId: string): Promise<number> {
    return (await c.query<{ layout_revision: number }>('UPDATE stores SET layout_revision = layout_revision + 1 WHERE id=$1 RETURNING layout_revision', [storeId])).rows[0].layout_revision;
  }

  async saveLayout(actor: Actor, dto: SaveLayoutDto) {
    const result = await this.db.tx(async (c) => {
      // Kunci baris store agar dua manager yang menyimpan bersamaan diserialkan.
      const cur = (await c.query<{ layout_revision: number }>('SELECT layout_revision FROM stores WHERE id=$1 FOR UPDATE', [actor.storeId])).rows[0].layout_revision;
      if (cur !== dto.baseRevision) {
        throw conflict('LAYOUT_CONFLICT', 'Layout sudah diubah oleh pengguna lain. Muat ulang lalu ulangi perubahan.', [{ currentRevision: cur }]);
      }
      const ids = dto.tables.map((t) => t.id);
      if (new Set(ids).size !== ids.length) throw badRequest('VALIDATION_ERROR', 'ID meja duplikat');
      const existing = (await c.query<{ id: string }>('SELECT id FROM dining_tables WHERE store_id=$1 AND id = ANY($2::uuid[])', [actor.storeId, ids])).rowCount;
      if (existing !== ids.length) throw badRequest('VALIDATION_ERROR', 'Ada meja yang tidak dikenal');
      let changed = 0;
      for (const t of dto.tables) {
        const r = await c.query(
          `UPDATE dining_tables SET position_x=$3, position_y=$4, width=$5, height=$6, shape=$7, layout_version = layout_version + 1, updated_at = now()
            WHERE id=$1 AND store_id=$2 AND (position_x, position_y, width, height, shape) IS DISTINCT FROM ($3::int,$4::int,$5::int,$6::int,$7::text)`,
          [t.id, actor.storeId, t.positionX, t.positionY, t.width, t.height, t.shape]);
        changed += r.rowCount ?? 0;
      }
      const revision = changed > 0 ? await this.bumpRevision(c, actor.storeId) : cur;
      if (changed > 0) await this.audit.log(actor, actor.storeId, 'table.layout.updated', 'store', actor.storeId, { revision, changedTables: changed }, c);
      return { revision, changed };
    });
    if (result.changed > 0) this.ws.emit(actor.storeId, WS_EVENTS.TABLE_LAYOUT_UPDATED, actor.storeId, { revision: result.revision }, result.revision);
    return { ...(await this.layout(actor.storeId)), changed: result.changed };
  }

  async create(actor: Actor, dto: CreateTableDto) {
    const row = await this.db.tx(async (c) => {
      await this.requireActiveArea(c, actor.storeId, dto.areaId);
      const n = (await c.query<{ n: number }>('SELECT count(*)::int AS n FROM dining_tables WHERE store_id=$1', [actor.storeId])).rows[0].n;
      const t = (await c.query<{ id: string }>(
        `INSERT INTO dining_tables(store_id, area_id, table_number, table_label, name, capacity, shape, position_x, position_y)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [actor.storeId, dto.areaId, dto.tableNumber, (dto.label ?? String(dto.tableNumber)).trim(), dto.name ?? null, dto.capacity ?? null, dto.shape ?? 'SQUARE', 30 + (n % 6) * 140, 30 + Math.floor(n / 6) * 140])).rows[0];
      const revision = await this.bumpRevision(c, actor.storeId);
      await this.audit.log(actor, actor.storeId, 'table.created', 'dining_table', t.id, { tableNumber: dto.tableNumber, label: dto.label ?? String(dto.tableNumber) }, c);
      return { id: t.id, revision };
    });
    this.ws.emit(actor.storeId, WS_EVENTS.TABLE_LAYOUT_UPDATED, actor.storeId, { revision: row.revision }, row.revision);
    return this.getOne(actor.storeId, row.id);
  }

  async getOne(storeId: string, id: string) {
    const r = (await this.db.query(`${TABLE_SQL} AND t.id = $2`, [storeId, id])).rows[0];
    if (!r) throw notFound('Meja');
    return r;
  }

  async patch(actor: Actor, id: string, dto: PatchTableDto) {
    const revision = await this.db.tx(async (c) => {
      if (dto.areaId) await this.requireActiveArea(c, actor.storeId, dto.areaId);
      const r = await c.query(
        `UPDATE dining_tables SET name = COALESCE($3, name), capacity = COALESCE($4, capacity), area_id = COALESCE($5, area_id), table_label = COALESCE($6, table_label), layout_version = layout_version + 1, updated_at = now()
          WHERE id=$1 AND store_id=$2 RETURNING id`, [id, actor.storeId, dto.name ?? null, dto.capacity ?? null, dto.areaId ?? null, dto.label?.trim() ?? null]);
      if (!r.rowCount) throw notFound('Meja');
      const rev = await this.bumpRevision(c, actor.storeId);
      await this.audit.log(actor, actor.storeId, 'table.updated', 'dining_table', id, { ...dto }, c);
      return rev;
    });
    this.ws.emit(actor.storeId, WS_EVENTS.TABLE_LAYOUT_UPDATED, actor.storeId, { revision }, revision);
    return this.getOne(actor.storeId, id);
  }

  private async requireActiveArea(c: PoolClient, storeId: string, areaId: string) {
    const a = (await c.query<{ is_active: boolean }>('SELECT is_active FROM dining_areas WHERE id=$1 AND store_id=$2', [areaId, storeId])).rows[0];
    if (!a) throw notFound('Area');
    if (!a.is_active) throw conflict('AREA_INACTIVE', 'Area meja nonaktif');
  }

  async listAreas(storeId: string) {
    return (await this.db.query(`${AREA_SQL} ORDER BY a.sort_order, a.name`, [storeId])).rows;
  }

  private async getArea(storeId: string, id: string) {
    const r = (await this.db.query(`${AREA_SQL} AND a.id=$2`, [storeId, id])).rows[0];
    if (!r) throw notFound('Area');
    return r;
  }

  private async areaChanged(actor: Actor, revision: number) {
    this.ws.emit(actor.storeId, WS_EVENTS.TABLE_LAYOUT_UPDATED, actor.storeId, { revision }, revision);
  }

  async createArea(actor: Actor, dto: CreateAreaDto) {
    const name = dto.name.trim();
    if (!name) throw badRequest('VALIDATION_ERROR', 'Nama area wajib diisi');
    const { id, revision } = await this.db.tx(async (c) => {
      if ((await c.query('SELECT 1 FROM dining_areas WHERE store_id=$1 AND lower(name)=lower($2)', [actor.storeId, name])).rowCount) throw conflict('AREA_NAME_EXISTS', 'Nama area sudah dipakai');
      const next = (await c.query<{ n: number }>('SELECT COALESCE(max(sort_order),0)+1 AS n FROM dining_areas WHERE store_id=$1', [actor.storeId])).rows[0].n;
      const a = (await c.query<{ id: string }>('INSERT INTO dining_areas(store_id, name, sort_order) VALUES ($1,$2,$3) RETURNING id', [actor.storeId, name, next])).rows[0];
      const revision = await this.bumpRevision(c, actor.storeId);
      await this.audit.log(actor, actor.storeId, 'area.created', 'dining_area', a.id, { name }, c);
      return { id: a.id, revision };
    });
    await this.areaChanged(actor, revision);
    return this.getArea(actor.storeId, id);
  }

  async patchArea(actor: Actor, id: string, dto: PatchAreaDto) {
    const name = dto.name?.trim();
    if (dto.name !== undefined && !name) throw badRequest('VALIDATION_ERROR', 'Nama area wajib diisi');
    const revision = await this.db.tx(async (c) => {
      if (name && (await c.query('SELECT 1 FROM dining_areas WHERE store_id=$1 AND lower(name)=lower($2) AND id<>$3', [actor.storeId, name, id])).rowCount) throw conflict('AREA_NAME_EXISTS', 'Nama area sudah dipakai');
      const r = await c.query('UPDATE dining_areas SET name = COALESCE($3, name), sort_order = COALESCE($4, sort_order) WHERE id=$1 AND store_id=$2 RETURNING id', [id, actor.storeId, name ?? null, dto.sortOrder ?? null]);
      if (!r.rowCount) throw notFound('Area');
      const rev = await this.bumpRevision(c, actor.storeId);
      await this.audit.log(actor, actor.storeId, 'area.updated', 'dining_area', id, { name, sortOrder: dto.sortOrder }, c);
      return rev;
    });
    await this.areaChanged(actor, revision);
    return this.getArea(actor.storeId, id);
  }

  /** Area tidak pernah dihapus (meja & riwayat order merujuknya); hanya dinonaktifkan. */
  async setAreaActive(actor: Actor, id: string, active: boolean) {
    const revision = await this.db.tx(async (c) => {
      const a = (await c.query<{ is_active: boolean }>('SELECT is_active FROM dining_areas WHERE id=$1 AND store_id=$2 FOR UPDATE', [id, actor.storeId])).rows[0];
      if (!a) throw notFound('Area');
      if (a.is_active === active) return null;
      if (!active) {
        const busy = (await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM dining_tables WHERE area_id=$1 AND status <> 'DISABLED'`, [id])).rows[0].n;
        if (busy) throw conflict('AREA_HAS_ACTIVE_TABLES', `Area masih memiliki ${busy} meja aktif. Pindahkan ke area lain atau nonaktifkan mejanya dulu.`);
        const others = (await c.query<{ n: number }>('SELECT count(*)::int AS n FROM dining_areas WHERE store_id=$1 AND is_active AND id<>$2', [actor.storeId, id])).rows[0].n;
        if (!others) throw conflict('LAST_AREA', 'Minimal harus ada satu area aktif.');
      }
      await c.query('UPDATE dining_areas SET is_active=$2 WHERE id=$1', [id, active]);
      const rev = await this.bumpRevision(c, actor.storeId);
      await this.audit.log(actor, actor.storeId, active ? 'area.activated' : 'area.deactivated', 'dining_area', id, {}, c);
      return rev;
    });
    if (revision !== null) await this.areaChanged(actor, revision);
    return this.getArea(actor.storeId, id);
  }

  async setEnabled(actor: Actor, id: string, enabled: boolean) {
    await this.db.tx(async (c) => {
      const t = (await c.query<{ status: string }>('SELECT status FROM dining_tables WHERE id=$1 AND store_id=$2 FOR UPDATE', [id, actor.storeId])).rows[0];
      if (!t) throw notFound('Meja');
      if (enabled) {
        if (t.status !== 'DISABLED') return;
        const ar = (await c.query<{ is_active: boolean }>('SELECT a.is_active FROM dining_areas a JOIN dining_tables t ON t.area_id=a.id WHERE t.id=$1', [id])).rows[0];
        if (ar && !ar.is_active) throw conflict('AREA_INACTIVE', 'Area meja ini nonaktif. Pindahkan meja ke area aktif atau aktifkan areanya dulu.');
        await c.query(`UPDATE dining_tables SET status='EMPTY', updated_at=now() WHERE id=$1`, [id]);
      } else {
        if (t.status === 'DISABLED') return;
        if (t.status !== 'EMPTY') throw conflict('TABLE_IN_USE', 'Meja masih memiliki order aktif, tidak bisa dinonaktifkan');
        await c.query(`UPDATE dining_tables SET status='DISABLED', updated_at=now() WHERE id=$1`, [id]);
      }
      await this.audit.log(actor, actor.storeId, enabled ? 'table.enabled' : 'table.disabled', 'dining_table', id, {}, c);
    });
    const row = await this.getOne(actor.storeId, id);
    this.ws.emit(actor.storeId, WS_EVENTS.TABLE_STATUS_CHANGED, id, { tableId: id, status: row.status });
    return row;
  }
}

@ApiTags('tables')
@Controller('tables')
export class TablesController {
  constructor(private readonly svc: TablesService) {}

  @Get() @RequirePermissions('table.view')
  list(@CurrentActor() a: Actor) { return this.svc.list(a.storeId); }

  @Get('areas') @RequirePermissions('table.view')
  areas(@CurrentActor() a: Actor) { return this.svc.listAreas(a.storeId); }

  @Post('areas') @RequirePermissions('table.manage')
  createArea(@CurrentActor() a: Actor, @Body() dto: CreateAreaDto) { return this.svc.createArea(a, dto); }

  @Patch('areas/:id') @RequirePermissions('table.manage')
  patchArea(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PatchAreaDto) { return this.svc.patchArea(a, id, dto); }

  @Post('areas/:id/deactivate') @HttpCode(200) @RequirePermissions('table.manage')
  deactivateArea(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.svc.setAreaActive(a, id, false); }

  @Post('areas/:id/activate') @HttpCode(200) @RequirePermissions('table.manage')
  activateArea(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.svc.setAreaActive(a, id, true); }

  @Get('layout') @RequirePermissions('table.view')
  layout(@CurrentActor() a: Actor) { return this.svc.layout(a.storeId); }

  @Put('layout') @RequirePermissions('table.layout.edit')
  saveLayout(@CurrentActor() a: Actor, @Body() dto: SaveLayoutDto) { return this.svc.saveLayout(a, dto); }

  @Post() @RequirePermissions('table.manage')
  create(@CurrentActor() a: Actor, @Body() dto: CreateTableDto) { return this.svc.create(a, dto); }

  @Patch(':id') @RequirePermissions('table.manage')
  patch(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PatchTableDto) { return this.svc.patch(a, id, dto); }

  @Post(':id/disable') @HttpCode(200) @RequirePermissions('table.manage')
  disable(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.svc.setEnabled(a, id, false); }

  @Post(':id/enable') @HttpCode(200) @RequirePermissions('table.manage')
  enable(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.svc.setEnabled(a, id, true); }
}

@Module({ controllers: [TablesController], providers: [TablesService], exports: [TablesService] })
export class TablesModule {}
