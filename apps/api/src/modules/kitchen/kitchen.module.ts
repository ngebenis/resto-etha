import { Body, Controller, Get, HttpCode, Injectable, Module, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';
import { KITCHEN_ITEM_STATUS, WS_EVENTS } from '@resto/shared';
import { AuditService } from '../../common/audit.service';
import { badRequest, conflict, notFound } from '../../common/errors';
import { EventsGateway } from '../../common/events.gateway';
import { Actor, CurrentActor, RequirePermissions } from '../../common/request-context';
import { DbService } from '../../db/db.service';

class StatusDto {
  @IsIn(['PREPARING', 'READY', 'SERVED']) status!: 'PREPARING' | 'READY' | 'SERVED';
}
class StationDto { @IsString() @MinLength(2) @MaxLength(60) name!: string; }
class PatchStationDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(60) name?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
/** Stasiun bawaan: dipakai sebagai tujuan produk tanpa stasiun, jadi tidak boleh diganti nama atau dinonaktifkan. */
const DEFAULT_STATION = 'Dapur Utama';
class TicketQuery {
  @IsOptional() @IsUUID() stationId?: string;
}

// Perpindahan status yang diizinkan. CANCELLED hanya lewat pembatalan item/order (dengan alasan & audit).
const TRANSITIONS: Record<string, string[]> = {
  NEW: ['PREPARING', 'READY'],
  PREPARING: ['READY'],
  READY: ['SERVED'],
  SERVED: [],
  CANCELLED: [],
};
void KITCHEN_ITEM_STATUS;

@Injectable()
export class KitchenService {
  constructor(private readonly db: DbService, private readonly audit: AuditService, private readonly ws: EventsGateway) {}

  async stations(storeId: string) {
    return (await this.db.query('SELECT id, name FROM kitchen_stations WHERE store_id=$1 AND is_active ORDER BY name', [storeId])).rows;
  }

  async allStations(storeId: string) {
    return (await this.db.query(
      `SELECT s.id, s.name, s.is_active AS "isActive", (s.name=$2) AS "isDefault",
              (SELECT count(*)::int FROM products p WHERE p.station_id=s.id AND p.is_active) AS products
         FROM kitchen_stations s WHERE s.store_id=$1 ORDER BY (s.name=$2) DESC, s.is_active DESC, s.name`, [storeId, DEFAULT_STATION])).rows;
  }

  async createStation(a: Actor, dto: StationDto) {
    const name = dto.name.trim();
    const id = await this.db.tx(async (c) => {
      if ((await c.query('SELECT 1 FROM kitchen_stations WHERE store_id=$1 AND lower(btrim(name))=lower($2)', [a.storeId, name])).rowCount) throw conflict('STATION_NAME_EXISTS', 'Nama stasiun sudah ada');
      const r = (await c.query<{ id: string }>('INSERT INTO kitchen_stations(store_id, name) VALUES ($1,$2) RETURNING id', [a.storeId, name])).rows[0];
      await this.audit.log(a, a.storeId, 'station.created', 'kitchen_station', r.id, { name }, c);
      return r.id;
    });
    return (await this.allStations(a.storeId)).find((x) => (x as { id: string }).id === id);
  }

  async patchStation(a: Actor, id: string, dto: PatchStationDto) {
    await this.db.tx(async (c) => {
      const st = (await c.query<{ name: string; is_active: boolean }>('SELECT name, is_active FROM kitchen_stations WHERE id=$1 AND store_id=$2 FOR UPDATE', [id, a.storeId])).rows[0];
      if (!st) throw notFound('Stasiun');
      const name = dto.name?.trim();
      if (st.name === DEFAULT_STATION && ((name && name !== st.name) || dto.isActive === false)) throw conflict('DEFAULT_STATION', `Stasiun "${DEFAULT_STATION}" adalah stasiun bawaan dan tidak boleh diganti nama atau dinonaktifkan`);
      if (name && name !== st.name && (await c.query('SELECT 1 FROM kitchen_stations WHERE store_id=$1 AND lower(btrim(name))=lower($2) AND id<>$3', [a.storeId, name, id])).rowCount) throw conflict('STATION_NAME_EXISTS', 'Nama stasiun sudah ada');
      if (name === DEFAULT_STATION && st.name !== DEFAULT_STATION) throw badRequest('DEFAULT_STATION', 'Nama itu dicadangkan untuk stasiun bawaan');
      if (dto.isActive === false && st.is_active) {
        if ((await c.query('SELECT 1 FROM products WHERE station_id=$1 AND is_active LIMIT 1', [id])).rowCount) throw conflict('STATION_HAS_PRODUCTS', 'Masih ada produk aktif di stasiun ini. Pindahkan produknya dulu');
        if ((await c.query(`SELECT 1 FROM kitchen_ticket_items i JOIN kitchen_tickets k ON k.id=i.ticket_id WHERE k.station_id=$1 AND i.status IN ('NEW','PREPARING','READY') LIMIT 1`, [id])).rowCount) throw conflict('STATION_HAS_OPEN_TICKETS', 'Masih ada item di stasiun ini yang belum selesai disajikan');
      }
      await c.query('UPDATE kitchen_stations SET name=COALESCE($3,name), is_active=COALESCE($4,is_active) WHERE id=$1 AND store_id=$2', [id, a.storeId, name ?? null, dto.isActive ?? null]);
      await this.audit.log(a, a.storeId, 'station.updated', 'kitchen_station', id, { from: st.name, ...dto }, c);
    });
    return (await this.allStations(a.storeId)).find((x) => (x as { id: string }).id === id);
  }

  /** FIFO. Tiket tetap tampil selama ada item aktif atau pembatalan baru (15 menit) agar dapur melihat notifikasi pembatalan. */
  async tickets(storeId: string, stationId?: string) {
    return (await this.db.query(
      `SELECT k.id, k.batch_no AS "batchNo", (k.batch_no > 1) AS additional, k.created_at AS "createdAt", k.station_id AS "stationId",
              o.id AS "orderId", o.order_no AS "orderNo", t.table_number AS "tableNumber", t.table_label AS "tableLabel",
              json_agg(json_build_object('id', ki.id, 'orderItemId', i.id, 'name', i.product_name, 'quantity', i.quantity, 'note', i.note,
                       'status', ki.status, 'cancelReason', i.cancel_reason,
                       'modifiers', COALESCE((SELECT json_agg(m.name ORDER BY m.name) FROM order_item_modifiers m WHERE m.order_item_id = i.id), '[]'::json))
                       ORDER BY i.created_at, i.id) AS items
         FROM kitchen_tickets k
         JOIN orders o ON o.id = k.order_id
         LEFT JOIN dining_tables t ON t.id = o.table_id
         JOIN kitchen_ticket_items ki ON ki.ticket_id = k.id
         JOIN order_items i ON i.id = ki.order_item_id
        WHERE k.store_id = $1 AND ($2::uuid IS NULL OR k.station_id = $2)
        GROUP BY k.id, o.id, t.table_number, t.table_label
       HAVING bool_or(ki.status IN ('NEW','PREPARING','READY') OR (ki.status = 'CANCELLED' AND ki.status_changed_at > now() - interval '15 minutes'))
        ORDER BY k.created_at, k.id`, [storeId, stationId ?? null])).rows;
  }

  async setStatus(a: Actor, itemId: string, next: string) {
    const info = await this.db.tx(async (c) => {
      const k = (await c.query<{ id: string; status: string; order_item_id: string; order_id: string; name: string }>(
        `SELECT ki.id, ki.status, ki.order_item_id, i.order_id, i.product_name AS name
           FROM kitchen_ticket_items ki JOIN kitchen_tickets t ON t.id=ki.ticket_id JOIN order_items i ON i.id=ki.order_item_id
          WHERE ki.id=$1 AND t.store_id=$2 FOR UPDATE OF ki`, [itemId, a.storeId])).rows[0];
      if (!k) throw notFound('Item dapur');
      if (k.status === next) return k; // idempotent
      if (!TRANSITIONS[k.status]?.includes(next)) throw conflict('INVALID_TRANSITION', `Status ${k.status} tidak dapat diubah ke ${next}`);
      await c.query('UPDATE kitchen_ticket_items SET status=$2, status_changed_by=$3, status_changed_at=now() WHERE id=$1', [itemId, next, a.id]);
      await c.query('INSERT INTO order_events(order_id, event_type, actor_user_id, device_id, payload) VALUES ($1,$2,$3,$4,$5)',
        [k.order_id, 'KITCHEN_STATUS', a.id, a.deviceId, JSON.stringify({ orderItemId: k.order_item_id, from: k.status, to: next })]);
      await this.audit.log(a, a.storeId, 'kitchen.item_status', 'kitchen_ticket_item', itemId, { from: k.status, to: next }, c);
      return k;
    });
    this.ws.emit(a.storeId, WS_EVENTS.KITCHEN_ITEM_STATUS_CHANGED, itemId, { id: itemId, orderId: info.order_id, orderItemId: info.order_item_id, status: next, name: info.name });
    return { id: itemId, status: next };
  }
}

@ApiTags('kitchen')
@Controller('kitchen')
export class KitchenController {
  constructor(private readonly svc: KitchenService) {}
  @Get('stations') @RequirePermissions('kitchen.view')
  stations(@CurrentActor() a: Actor) { return this.svc.stations(a.storeId); }
  @Get('stations/manage') @RequirePermissions('menu.manage')
  allStations(@CurrentActor() a: Actor) { return this.svc.allStations(a.storeId); }
  @Post('stations') @HttpCode(200) @RequirePermissions('menu.manage')
  createStation(@CurrentActor() a: Actor, @Body() dto: StationDto) { return this.svc.createStation(a, dto); }
  @Patch('stations/:id') @RequirePermissions('menu.manage')
  patchStation(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PatchStationDto) { return this.svc.patchStation(a, id, dto); }
  @Get('tickets') @RequirePermissions('kitchen.view')
  tickets(@CurrentActor() a: Actor, @Query() q: TicketQuery) { return this.svc.tickets(a.storeId, q.stationId); }
  @Patch('items/:id/status') @HttpCode(200) @RequirePermissions('kitchen.update')
  status(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: StatusDto) { return this.svc.setStatus(a, id, dto.status); }
}

@Module({ controllers: [KitchenController], providers: [KitchenService] })
export class KitchenModule {}
