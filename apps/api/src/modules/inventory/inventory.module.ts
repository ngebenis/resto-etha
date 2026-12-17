import { Body, Controller, Get, HttpCode, Injectable, Module, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { PoolClient } from 'pg';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsNumber, IsOptional, IsString, IsUUID, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { AuditService } from '../../common/audit.service';
import { badRequest, conflict, notFound } from '../../common/errors';
import { Actor, CurrentActor, RequirePermissions } from '../../common/request-context';
import { DbService } from '../../db/db.service';
import { applyMovement, stockValuation, toBase } from './stock';

const Q3 = { maxDecimalPlaces: 3, allowNaN: false, allowInfinity: false } as const;

class CreateIngredientDto {
  @IsString() @MinLength(1) @MaxLength(80) name!: string;
  @IsString() @MaxLength(20) baseUnit!: string;
  @IsOptional() @IsUUID() categoryId?: string;
  @IsOptional() @Type(() => Number) @IsNumber(Q3) @Min(0) minStock?: number;
}
class PatchIngredientDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(80) name?: string;
  @IsOptional() @IsUUID() categoryId?: string;
  @IsOptional() @Type(() => Number) @IsNumber(Q3) @Min(0) minStock?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
class UnitConversionDto {
  @IsString() @MaxLength(20) unitCode!: string;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 6, allowNaN: false, allowInfinity: false }) @Min(0.000001) factorToBase!: number;
}
class CategoryDto { @IsString() @MinLength(1) @MaxLength(60) name!: string; }
class WasteDto {
  @IsUUID() id!: string;
  @IsUUID() ingredientId!: string;
  @Type(() => Number) @IsNumber(Q3) @Min(0.001) quantity!: number;
  @IsOptional() @IsString() @MaxLength(20) unitCode?: string;
  @IsString() @MinLength(3) @MaxLength(200) reason!: string;
}
class AdjustDto {
  @IsUUID() id!: string;
  @IsUUID() ingredientId!: string;
  /** Selisih bertanda dalam satuan dasar: positif menambah, negatif mengurangi. */
  @Type(() => Number) @IsNumber(Q3) delta!: number;
  @IsString() @MinLength(3) @MaxLength(200) reason!: string;
  /** Opsional, hanya berlaku bila delta positif: harga per satuan dasar (Rp). Kosong = harga belum diisi (tidak dihitung nol). */
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 4, allowNaN: false, allowInfinity: false }) @Min(0) unitCost?: number;
}
class OpnameLineDto {
  @IsUUID() ingredientId!: string;
  @Type(() => Number) @IsNumber(Q3) @Min(0) countedQuantity!: number;
  /** Opsional, hanya dipakai bila hitungan fisik lebih besar dari saldo: harga per satuan dasar (Rp). Tidak wajib. */
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 4, allowNaN: false, allowInfinity: false }) @Min(0) unitCost?: number;
}
class CostingDto { @IsIn(['AVERAGE', 'FIFO']) method!: 'AVERAGE' | 'FIFO'; }
class OpnameDto {
  @IsUUID() id!: string;
  @IsOptional() @IsString() @MaxLength(200) note?: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => OpnameLineDto) lines!: OpnameLineDto[];
}

const ING_SQL = `
  SELECT i.id, i.name, i.base_unit AS "baseUnit", i.min_stock AS "minStock", i.is_active AS "isActive", i.category_id AS "categoryId", c.name AS "categoryName",
         COALESCE(b.quantity,0) AS quantity, (i.min_stock > 0 AND COALESCE(b.quantity,0) < i.min_stock) AS low,
         COALESCE((SELECT json_agg(json_build_object('unitCode', u.unit_code, 'factorToBase', u.factor_to_base) ORDER BY u.unit_code) FROM ingredient_units u WHERE u.ingredient_id=i.id), '[]'::json) AS units
    FROM ingredients i LEFT JOIN inventory_balances b ON b.ingredient_id=i.id LEFT JOIN inventory_categories c ON c.id=i.category_id`;

@Injectable()
export class InventoryService {
  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  private async unitExists(code: string) {
    if (!(await this.db.query('SELECT 1 FROM units_of_measure WHERE code=$1', [code])).rows[0]) throw badRequest('UNIT_NOT_FOUND', `Satuan ${code} tidak dikenal`);
  }
  async getIngredient(a: Actor, id: string) {
    const r = (await this.db.query(`${ING_SQL} WHERE i.id=$1 AND i.store_id=$2`, [id, a.storeId])).rows[0];
    if (!r) throw notFound('Bahan');
    return r;
  }
  async createIngredient(a: Actor, dto: CreateIngredientDto) {
    await this.unitExists(dto.baseUnit);
    const id = await this.db.tx(async (c) => {
      if (dto.categoryId && !(await c.query('SELECT 1 FROM inventory_categories WHERE id=$1 AND store_id=$2', [dto.categoryId, a.storeId])).rows[0]) throw notFound('Kategori');
      try {
        const id = (await c.query<{ id: string }>('INSERT INTO ingredients(store_id,name,base_unit,category_id,min_stock) VALUES ($1,$2,$3,$4,$5) RETURNING id',
          [a.storeId, dto.name.trim(), dto.baseUnit, dto.categoryId ?? null, dto.minStock ?? 0])).rows[0].id;
        await this.audit.log(a, a.storeId, 'inventory.ingredient_created', 'ingredient', id, { name: dto.name, baseUnit: dto.baseUnit }, c);
        return id;
      } catch (e) {
        if ((e as { code?: string }).code === '23505') throw conflict('INGREDIENT_EXISTS', 'Nama bahan sudah ada');
        throw e;
      }
    });
    return this.getIngredient(a, id);
  }
  async patchIngredient(a: Actor, id: string, dto: PatchIngredientDto) {
    await this.db.tx(async (c) => {
      const r = await c.query(
        `UPDATE ingredients SET name=COALESCE($3,name), category_id=COALESCE($4,category_id), min_stock=COALESCE($5,min_stock), is_active=COALESCE($6,is_active) WHERE id=$1 AND store_id=$2 RETURNING id`,
        [id, a.storeId, dto.name?.trim() ?? null, dto.categoryId ?? null, dto.minStock ?? null, dto.isActive ?? null]);
      if (!r.rows[0]) throw notFound('Bahan');
      await this.audit.log(a, a.storeId, 'inventory.ingredient_updated', 'ingredient', id, { ...dto }, c);
    });
    return this.getIngredient(a, id);
  }
  async setConversion(a: Actor, id: string, dto: UnitConversionDto) {
    await this.unitExists(dto.unitCode);
    await this.db.tx(async (c) => {
      const ing = (await c.query<{ base_unit: string }>('SELECT base_unit FROM ingredients WHERE id=$1 AND store_id=$2', [id, a.storeId])).rows[0];
      if (!ing) throw notFound('Bahan');
      if (ing.base_unit === dto.unitCode) throw badRequest('VALIDATION_ERROR', 'Satuan dasar tidak perlu konversi');
      await c.query('INSERT INTO ingredient_units(ingredient_id, unit_code, factor_to_base) VALUES ($1,$2,$3) ON CONFLICT (ingredient_id, unit_code) DO UPDATE SET factor_to_base=EXCLUDED.factor_to_base', [id, dto.unitCode, dto.factorToBase]);
      await this.audit.log(a, a.storeId, 'inventory.conversion_set', 'ingredient', id, { ...dto }, c);
    });
    return this.getIngredient(a, id);
  }

  async waste(a: Actor, dto: WasteDto) {
    const out = await this.db.tx(async (c) => {
      const { baseQty } = await toBase(c, a.storeId, dto.ingredientId, dto.unitCode, dto.quantity);
      const r = await applyMovement(c, { id: dto.id, storeId: a.storeId, ingredientId: dto.ingredientId, kind: 'WASTE', delta: -baseQty, reason: dto.reason.trim(), by: a.id });
      if (!r.duplicate) await this.audit.log(a, a.storeId, 'inventory.waste', 'ingredient', dto.ingredientId, { movementId: r.id, quantityBase: baseQty, reason: dto.reason }, c);
      return r;
    });
    return { movementId: out.id, balanceAfter: out.balanceAfter, duplicate: out.duplicate };
  }

  /** Koreksi stok. Hanya pemegang izin approve (supervisor ke atas) — pelaku sekaligus penyetuju tercatat. */
  async adjust(a: Actor, dto: AdjustDto) {
    if (dto.delta === 0) throw badRequest('VALIDATION_ERROR', 'Selisih tidak boleh nol');
    const out = await this.db.tx(async (c) => {
      const r = await applyMovement(c, { id: dto.id, storeId: a.storeId, ingredientId: dto.ingredientId, kind: 'ADJUSTMENT', delta: dto.delta, unitCost: dto.delta > 0 ? (dto.unitCost ?? null) : null, reason: dto.reason.trim(), by: a.id, approvedBy: a.id });
      if (!r.duplicate) await this.audit.log(a, a.storeId, 'inventory.adjustment', 'ingredient', dto.ingredientId, { movementId: r.id, delta: dto.delta, reason: dto.reason }, c);
      return r;
    });
    return { movementId: out.id, balanceAfter: out.balanceAfter, duplicate: out.duplicate };
  }

  async costing(a: Actor) {
    const r = (await this.db.query<{ method: string; changedAt: string | null }>('SELECT costing_method AS method, costing_changed_at AS "changedAt" FROM stores WHERE id=$1', [a.storeId])).rows[0];
    return { method: r.method, changedAt: r.changedAt };
  }
  /** Ganti metode valuasi. Hanya berlaku untuk pergerakan stok sesudahnya; snapshot biaya lama tidak diubah. */
  async setCosting(a: Actor, dto: CostingDto) {
    return this.db.tx(async (c) => {
      const cur = (await c.query<{ m: string }>('SELECT costing_method AS m FROM stores WHERE id=$1 FOR UPDATE', [a.storeId])).rows[0].m;
      if (cur === dto.method) return this.costingWith(c, a);
      await c.query('UPDATE stores SET costing_method=$2, costing_changed_at=now() WHERE id=$1', [a.storeId, dto.method]);
      await this.audit.log(a, a.storeId, 'inventory.costing_changed', 'store', a.storeId, { from: cur, to: dto.method }, c);
      return this.costingWith(c, a);
    });
  }
  private async costingWith(c: PoolClient, a: Actor) {
    const r = (await c.query<{ method: string; changedAt: string | null }>('SELECT costing_method AS method, costing_changed_at AS "changedAt" FROM stores WHERE id=$1', [a.storeId])).rows[0];
    return { method: r.method, changedAt: r.changedAt };
  }

  /**
   * Nilai stok saat ini. Rata-rata bergerak = stok berharga x rata-rata; FIFO = jumlah sisa lapisan x harga lapisan.
   * Stok tanpa harga TIDAK dihitung nol: dilaporkan terpisah (unknownQuantity) dan ditandai.
   */
  async valuation(a: Actor) { return stockValuation(this.db, a.storeId); }

  /** Stock opname / saldo awal: hitungan fisik menjadi saldo baru. Bahan tanpa riwayat → OPENING, selainnya OPNAME. */
  async opname(a: Actor, dto: OpnameDto) {
    if (new Set(dto.lines.map((l) => l.ingredientId)).size !== dto.lines.length) throw badRequest('VALIDATION_ERROR', 'Bahan duplikat pada opname');
    return this.db.tx(async (c) => {
      const prev = (await c.query('SELECT 1 FROM stock_opnames WHERE id=$1 AND store_id=$2', [dto.id, a.storeId])).rows[0];
      if (prev) return { id: dto.id, duplicate: true, changed: [] as unknown[] };
      await c.query('INSERT INTO stock_opnames(id, store_id, note, lines, created_by) VALUES ($1,$2,$3,$4,$5)', [dto.id, a.storeId, dto.note ?? null, dto.lines.length, a.id]);
      const changed: { ingredientId: string; before: number; after: number; kind: string }[] = [];
      for (const l of dto.lines) {
        const ing = (await c.query('SELECT 1 FROM ingredients WHERE id=$1 AND store_id=$2', [l.ingredientId, a.storeId])).rows[0];
        if (!ing) throw notFound('Bahan');
        await c.query('INSERT INTO inventory_balances(ingredient_id, store_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [l.ingredientId, a.storeId]);
        const cur = (await c.query<{ quantity: number }>('SELECT quantity FROM inventory_balances WHERE ingredient_id=$1 FOR UPDATE', [l.ingredientId])).rows[0].quantity;
        const delta = (await c.query<{ d: number }>('SELECT round($1::numeric - $2::numeric, 3) AS d', [l.countedQuantity, cur])).rows[0].d;
        if (delta === 0) continue;
        const hasHistory = (await c.query('SELECT 1 FROM stock_movements WHERE ingredient_id=$1 LIMIT 1', [l.ingredientId])).rows[0];
        const kind = hasHistory ? 'OPNAME' : 'OPENING';
        await applyMovement(c, { storeId: a.storeId, ingredientId: l.ingredientId, kind, delta, unitCost: delta > 0 ? (l.unitCost ?? null) : null, reason: kind === 'OPNAME' ? `Stock opname${dto.note ? `: ${dto.note}` : ''}` : (dto.note ?? null), refType: 'OPNAME', refId: dto.id, by: a.id, approvedBy: a.id });
        changed.push({ ingredientId: l.ingredientId, before: cur, after: l.countedQuantity, kind });
      }
      await this.audit.log(a, a.storeId, 'inventory.opname', 'stock_opname', dto.id, { lines: dto.lines.length, changed }, c);
      return { id: dto.id, duplicate: false, changed };
    });
  }
}

@Controller('inventory')
export class InventoryController {
  constructor(private readonly svc: InventoryService, private readonly db: DbService, private readonly audit: AuditService) {}

  @Get('costing') @RequirePermissions('inventory.view')
  costing(@CurrentActor() a: Actor) { return this.svc.costing(a); }
  @Put('costing') @RequirePermissions('inventory.costing')
  setCosting(@CurrentActor() a: Actor, @Body() dto: CostingDto) { return this.svc.setCosting(a, dto); }
  @Get('valuation') @RequirePermissions('inventory.view')
  valuation(@CurrentActor() a: Actor) { return this.svc.valuation(a); }
  @Get('units') @RequirePermissions('inventory.view')
  async units() { return (await this.db.query('SELECT code, name FROM units_of_measure ORDER BY code')).rows; }

  @Get('categories') @RequirePermissions('inventory.view')
  async categories(@CurrentActor() a: Actor) { return (await this.db.query('SELECT id, name FROM inventory_categories WHERE store_id=$1 ORDER BY name', [a.storeId])).rows; }

  @Post('categories') @HttpCode(200) @RequirePermissions('inventory.manage')
  async createCategory(@CurrentActor() a: Actor, @Body() dto: CategoryDto) {
    try {
      return await this.db.tx(async (c) => {
        const r = (await c.query('INSERT INTO inventory_categories(store_id,name) VALUES ($1,$2) RETURNING id, name', [a.storeId, dto.name.trim()])).rows[0];
        await this.audit.log(a, a.storeId, 'inventory.category_created', 'inventory_category', r.id, { name: dto.name }, c);
        return r;
      });
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw conflict('CATEGORY_EXISTS', 'Kategori sudah ada');
      throw e;
    }
  }

  @Get('ingredients') @RequirePermissions('inventory.view')
  async ingredients(@CurrentActor() a: Actor, @Query('lowOnly') lowOnly?: string, @Query('includeInactive') inc?: string) {
    return (await this.db.query(`${ING_SQL} WHERE i.store_id=$1 AND ($2::boolean OR i.is_active) AND (NOT $3::boolean OR (i.min_stock > 0 AND COALESCE(b.quantity,0) < i.min_stock)) ORDER BY i.name`,
      [a.storeId, inc === 'true', lowOnly === 'true'])).rows;
  }
  @Get('alerts') @RequirePermissions('inventory.view')
  async alerts(@CurrentActor() a: Actor) {
    return (await this.db.query(`${ING_SQL} WHERE i.store_id=$1 AND i.is_active AND i.min_stock > 0 AND COALESCE(b.quantity,0) < i.min_stock ORDER BY i.name`, [a.storeId])).rows;
  }
  @Post('ingredients') @HttpCode(200) @RequirePermissions('inventory.manage')
  create(@CurrentActor() a: Actor, @Body() dto: CreateIngredientDto) { return this.svc.createIngredient(a, dto); }
  @Patch('ingredients/:id') @RequirePermissions('inventory.manage')
  patch(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PatchIngredientDto) { return this.svc.patchIngredient(a, id, dto); }
  @Put('ingredients/:id/units') @RequirePermissions('inventory.manage')
  units_(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UnitConversionDto) { return this.svc.setConversion(a, id, dto); }

  /** Kartu stok: riwayat movement terbaru dulu. */
  @Get('ingredients/:id/movements') @RequirePermissions('inventory.view')
  async card(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Query('limit') limit?: string, @Query('offset') offset?: string) {
    const ing = await this.svc.getIngredient(a, id);
    const lim = Math.min(200, Math.max(1, Number(limit) || 50));
    const off = Math.max(0, Number(offset) || 0);
    const rows = (await this.db.query(
      `SELECT m.id, m.kind, m.quantity_delta AS "quantityDelta", m.balance_after AS "balanceAfter", m.unit_cost AS "unitCost", m.reason, m.ref_type AS "refType", m.ref_id AS "refId",
              u.full_name AS "byName", m.created_at AS "createdAt"
         FROM stock_movements m JOIN users u ON u.id=m.created_by WHERE m.ingredient_id=$1 AND m.store_id=$2 ORDER BY m.created_at DESC, m.balance_after DESC LIMIT $3 OFFSET $4`, [id, a.storeId, lim, off])).rows;
    return { ingredient: ing, movements: rows, limit: lim, offset: off };
  }

  @Post('waste') @HttpCode(200) @RequirePermissions('inventory.waste')
  waste(@CurrentActor() a: Actor, @Body() dto: WasteDto) { return this.svc.waste(a, dto); }
  @Post('adjustments') @HttpCode(200) @RequirePermissions('inventory.approve')
  adjust(@CurrentActor() a: Actor, @Body() dto: AdjustDto) { return this.svc.adjust(a, dto); }
  @Post('opname') @HttpCode(200) @RequirePermissions('inventory.approve')
  opname(@CurrentActor() a: Actor, @Body() dto: OpnameDto) { return this.svc.opname(a, dto); }
}

@Module({ controllers: [InventoryController], providers: [InventoryService], exports: [InventoryService] })
export class InventoryModule {}
