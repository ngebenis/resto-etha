import { Body, Controller, Get, Injectable, Module, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsBoolean, IsInt, IsOptional, IsString, IsUUID, MaxLength, Min, MinLength } from 'class-validator';
import { PoolClient } from 'pg';
import { AuditService } from '../../common/audit.service';
import { badRequest, conflict, notFound } from '../../common/errors';
import { Actor, CurrentActor, RequirePermissions } from '../../common/request-context';
import { DbService } from '../../db/db.service';

class CreateCategoryDto {
  @IsString() @MinLength(1) @MaxLength(80) name!: string;
  @IsOptional() @IsInt() sortOrder?: number;
}
class CreateProductDto {
  @IsUUID() categoryId!: string;
  @IsString() @MinLength(1) @MaxLength(120) name!: string;
  @IsInt() @Min(0) price!: number;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @IsString() @MaxLength(40) sku?: string;
  /** Stasiun dapur yang membuat produk ini (mis. Dapur Minuman). Kosong = Dapur Utama. */
  @IsOptional() @IsUUID() stationId?: string;
}
class PatchProductDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(120) name?: string;
  @IsOptional() @IsInt() @Min(0) price?: number;
  @IsOptional() @IsBoolean() isAvailable?: boolean;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsUUID() stationId?: string;
}

class GroupDto {
  @IsString() @MinLength(1) @MaxLength(80) name!: string;
  @IsInt() @Min(0) minSelect!: number;
  @IsInt() @Min(1) maxSelect!: number;
}
class PatchGroupDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(80) name?: string;
  @IsOptional() @IsInt() @Min(0) minSelect?: number;
  @IsOptional() @IsInt() @Min(1) maxSelect?: number;
}
class ModifierDto {
  @IsString() @MinLength(1) @MaxLength(80) name!: string;
  /** Tambahan harga (>= 0). Harga modifier di-snapshot ke item order saat dipesan. */
  @IsInt() @Min(0) priceDelta!: number;
}
class PatchModifierDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(80) name?: string;
  @IsOptional() @IsInt() @Min(0) priceDelta?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
class ProductGroupsDto { @IsArray() @ArrayMaxSize(20) @IsUUID(undefined, { each: true }) groupIds!: string[]; }

@Injectable()
export class MenuService {
  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  async catalog(storeId: string) {
    const categories = (await this.db.query(
      `SELECT id, name, sort_order AS "sortOrder" FROM product_categories WHERE store_id=$1 AND is_active ORDER BY sort_order, name`, [storeId])).rows;
    const products = (await this.db.query(
      `SELECT id, category_id AS "categoryId", sku, name, description, price, is_available AS "isAvailable", is_sample AS "isSample", station_id AS "stationId"
         FROM products WHERE store_id=$1 AND is_active ORDER BY name`, [storeId])).rows;
    const modifierGroups = await this.listGroups(storeId, true);
    const charges = (await this.db.query(
      `SELECT code, name, kind, rate_bps AS "rateBps", basis, is_active AS "isActive" FROM charge_rules WHERE store_id=$1`, [storeId])).rows;
    return { categories, products, charges, modifierGroups };
  }

  async listGroups(storeId: string, activeOnly = false) {
    return (await this.db.query(
      `SELECT g.id, g.name, g.min_select AS "minSelect", g.max_select AS "maxSelect",
              COALESCE((SELECT json_agg(json_build_object('id', m.id, 'name', m.name, 'priceDelta', m.price_delta, 'isActive', m.is_active) ORDER BY m.name)
                          FROM modifiers m WHERE m.group_id=g.id AND ($2::boolean = false OR m.is_active)), '[]'::json) AS modifiers,
              COALESCE((SELECT json_agg(pg.product_id) FROM product_modifier_groups pg WHERE pg.group_id=g.id), '[]'::json) AS "productIds"
         FROM modifier_groups g WHERE g.store_id=$1 ORDER BY g.name`, [storeId, activeOnly])).rows;
  }

  private checkRange(min: number, max: number) {
    if (max < min) throw badRequest('VALIDATION_ERROR', 'Maksimal pilihan tidak boleh kurang dari minimal');
  }
  async createGroup(a: Actor, dto: GroupDto) {
    this.checkRange(dto.minSelect, dto.maxSelect);
    try {
      const r = (await this.db.query('INSERT INTO modifier_groups(store_id, name, min_select, max_select) VALUES ($1,$2,$3,$4) RETURNING id', [a.storeId, dto.name.trim(), dto.minSelect, dto.maxSelect])).rows[0];
      await this.audit.log(a, a.storeId, 'menu.modifier_group.created', 'modifier_group', r.id, { ...dto });
      return (await this.listGroups(a.storeId)).find((g) => g.id === r.id);
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw conflict('GROUP_EXISTS', 'Nama grup modifier sudah ada');
      throw e;
    }
  }
  async patchGroup(a: Actor, id: string, dto: PatchGroupDto) {
    await this.db.tx(async (c) => {
      const g = (await c.query<{ min_select: number; max_select: number }>('SELECT min_select, max_select FROM modifier_groups WHERE id=$1 AND store_id=$2 FOR UPDATE', [id, a.storeId])).rows[0];
      if (!g) throw notFound('Grup modifier');
      const min = dto.minSelect ?? g.min_select, max = dto.maxSelect ?? g.max_select;
      this.checkRange(min, max);
      try {
        await c.query('UPDATE modifier_groups SET name=COALESCE($2,name), min_select=$3, max_select=$4 WHERE id=$1', [id, dto.name?.trim() ?? null, min, max]);
      } catch (e) {
        if ((e as { code?: string }).code === '23505') throw conflict('GROUP_EXISTS', 'Nama grup modifier sudah ada');
        throw e;
      }
      await this.audit.log(a, a.storeId, 'menu.modifier_group.updated', 'modifier_group', id, { ...dto }, c);
    });
    return (await this.listGroups(a.storeId)).find((g) => g.id === id);
  }
  async createModifier(a: Actor, groupId: string, dto: ModifierDto) {
    await this.db.tx(async (c) => {
      if (!(await c.query('SELECT 1 FROM modifier_groups WHERE id=$1 AND store_id=$2', [groupId, a.storeId])).rowCount) throw notFound('Grup modifier');
      try {
        const m = (await c.query<{ id: string }>('INSERT INTO modifiers(group_id, name, price_delta) VALUES ($1,$2,$3) RETURNING id', [groupId, dto.name.trim(), dto.priceDelta])).rows[0];
        await this.audit.log(a, a.storeId, 'menu.modifier.created', 'modifier', m.id, { groupId, ...dto }, c);
      } catch (e) {
        if ((e as { code?: string }).code === '23505') throw conflict('MODIFIER_EXISTS', 'Nama modifier sudah ada di grup ini');
        throw e;
      }
    });
    return (await this.listGroups(a.storeId)).find((g) => g.id === groupId);
  }
  async patchModifier(a: Actor, id: string, dto: PatchModifierDto) {
    let groupId = '';
    await this.db.tx(async (c) => {
      const m = (await c.query<{ group_id: string; price_delta: number }>(
        'SELECT m.group_id, m.price_delta FROM modifiers m JOIN modifier_groups g ON g.id=m.group_id WHERE m.id=$1 AND g.store_id=$2 FOR UPDATE OF m', [id, a.storeId])).rows[0];
      if (!m) throw notFound('Modifier');
      groupId = m.group_id;
      try {
        await c.query('UPDATE modifiers SET name=COALESCE($2,name), price_delta=COALESCE($3,price_delta), is_active=COALESCE($4,is_active) WHERE id=$1', [id, dto.name?.trim() ?? null, dto.priceDelta ?? null, dto.isActive ?? null]);
      } catch (e) {
        if ((e as { code?: string }).code === '23505') throw conflict('MODIFIER_EXISTS', 'Nama modifier sudah ada di grup ini');
        throw e;
      }
      await this.audit.log(a, a.storeId, 'menu.modifier.updated', 'modifier', id, { ...dto, previousPriceDelta: m.price_delta }, c);
    });
    return (await this.listGroups(a.storeId)).find((g) => g.id === groupId);
  }
  /** Ganti seluruh grup modifier milik produk. Order lama tidak berubah (modifier di-snapshot). */
  async setProductGroups(a: Actor, productId: string, dto: ProductGroupsDto) {
    const ids = [...new Set(dto.groupIds)];
    await this.db.tx(async (c) => {
      if (!(await c.query('SELECT 1 FROM products WHERE id=$1 AND store_id=$2 FOR UPDATE', [productId, a.storeId])).rowCount) throw notFound('Produk');
      const ok = (await c.query('SELECT count(*)::int n FROM modifier_groups WHERE store_id=$1 AND id = ANY($2)', [a.storeId, ids])).rows[0].n;
      if (ok !== ids.length) throw notFound('Grup modifier');
      await c.query('DELETE FROM product_modifier_groups WHERE product_id=$1', [productId]);
      for (const g of ids) await c.query('INSERT INTO product_modifier_groups(product_id, group_id) VALUES ($1,$2)', [productId, g]);
      await this.audit.log(a, a.storeId, 'menu.product.modifier_groups_set', 'product', productId, { groupIds: ids }, c);
    });
    return { productId, groupIds: ids };
  }

  async createCategory(a: Actor, dto: CreateCategoryDto) {
    const r = (await this.db.query(
      `INSERT INTO product_categories(store_id, name, sort_order) VALUES ($1,$2,$3) RETURNING id, name, sort_order AS "sortOrder"`,
      [a.storeId, dto.name.trim(), dto.sortOrder ?? 0])).rows[0];
    await this.audit.log(a, a.storeId, 'menu.category.created', 'product_category', r.id, { name: dto.name });
    return r;
  }

  async createProduct(a: Actor, dto: CreateProductDto) {
    return this.db.tx(async (c) => {
      const cat = await c.query('SELECT 1 FROM product_categories WHERE id=$1 AND store_id=$2', [dto.categoryId, a.storeId]);
      if (!cat.rowCount) throw notFound('Kategori');
      const stationId = dto.stationId ?? (await c.query<{ id: string }>(`SELECT id FROM kitchen_stations WHERE store_id=$1 AND is_active ORDER BY (name='Dapur Utama') DESC, name LIMIT 1`, [a.storeId])).rows[0]?.id ?? null;
      if (dto.stationId) await this.requireStation(c, a.storeId, dto.stationId);
      const st = { id: stationId };
      const p = (await c.query(
        `INSERT INTO products(store_id, category_id, station_id, sku, name, description, price) VALUES ($1,$2,$3,$4,$5,$6,$7)
         RETURNING id, name, price`, [a.storeId, dto.categoryId, st?.id ?? null, dto.sku ?? null, dto.name.trim(), dto.description ?? '', dto.price])).rows[0];
      await c.query('INSERT INTO product_price_history(product_id, old_price, new_price, changed_by) VALUES ($1,NULL,$2,$3)', [p.id, dto.price, a.id]);
      await this.audit.log(a, a.storeId, 'menu.product.created', 'product', p.id, { name: p.name, price: dto.price }, c);
      return p;
    });
  }

  private async requireStation(c: { query: PoolClient['query'] }, storeId: string, id: string) {
    const r = await (c as PoolClient).query<{ is_active: boolean }>('SELECT is_active FROM kitchen_stations WHERE id=$1 AND store_id=$2', [id, storeId]);
    if (!r.rows[0]) throw notFound('Stasiun dapur');
    if (!r.rows[0].is_active) throw conflict('STATION_INACTIVE', 'Stasiun dapur nonaktif');
  }

  async patchProduct(a: Actor, id: string, dto: PatchProductDto) {
    return this.db.tx(async (c) => {
      if (dto.stationId) await this.requireStation(c, a.storeId, dto.stationId);
      const old = (await c.query<{ price: number }>('SELECT price FROM products WHERE id=$1 AND store_id=$2 FOR UPDATE', [id, a.storeId])).rows[0];
      if (!old) throw notFound('Produk');
      const p = (await c.query(
        `UPDATE products SET name = COALESCE($3,name), price = COALESCE($4,price), is_available = COALESCE($5,is_available),
                is_active = COALESCE($6,is_active), station_id = COALESCE($7,station_id), updated_at = now() WHERE id=$1 AND store_id=$2 RETURNING id, name, price, is_available AS "isAvailable", station_id AS "stationId"`,
        [id, a.storeId, dto.name ?? null, dto.price ?? null, dto.isAvailable ?? null, dto.isActive ?? null, dto.stationId ?? null])).rows[0];
      if (dto.price !== undefined && dto.price !== old.price) {
        await c.query('INSERT INTO product_price_history(product_id, old_price, new_price, changed_by) VALUES ($1,$2,$3,$4)', [id, old.price, dto.price, a.id]);
        await this.audit.log(a, a.storeId, 'menu.product.price_changed', 'product', id, { from: old.price, to: dto.price }, c);
      } else {
        await this.audit.log(a, a.storeId, 'menu.product.updated', 'product', id, { ...dto }, c);
      }
      return p;
    });
  }
}

@ApiTags('menu')
@Controller('menu')
export class MenuController {
  constructor(private readonly svc: MenuService) {}
  @Get('catalog') @RequirePermissions('menu.view')
  catalog(@CurrentActor() a: Actor) { return this.svc.catalog(a.storeId); }
  @Post('categories') @RequirePermissions('menu.manage')
  createCategory(@CurrentActor() a: Actor, @Body() dto: CreateCategoryDto) { return this.svc.createCategory(a, dto); }
  @Get('modifier-groups') @RequirePermissions('menu.view')
  groups(@CurrentActor() a: Actor) { return this.svc.listGroups(a.storeId); }
  @Post('modifier-groups') @RequirePermissions('menu.manage')
  createGroup(@CurrentActor() a: Actor, @Body() dto: GroupDto) { return this.svc.createGroup(a, dto); }
  @Patch('modifier-groups/:id') @RequirePermissions('menu.manage')
  patchGroup(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PatchGroupDto) { return this.svc.patchGroup(a, id, dto); }
  @Post('modifier-groups/:id/modifiers') @RequirePermissions('menu.manage')
  createModifier(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ModifierDto) { return this.svc.createModifier(a, id, dto); }
  @Patch('modifiers/:id') @RequirePermissions('menu.manage')
  patchModifier(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PatchModifierDto) { return this.svc.patchModifier(a, id, dto); }
  @Put('products/:id/modifier-groups') @RequirePermissions('menu.manage')
  setGroups(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ProductGroupsDto) { return this.svc.setProductGroups(a, id, dto); }
  @Post('products') @RequirePermissions('menu.manage')
  createProduct(@CurrentActor() a: Actor, @Body() dto: CreateProductDto) { return this.svc.createProduct(a, dto); }
  @Patch('products/:id') @RequirePermissions('menu.manage')
  patch(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PatchProductDto) { return this.svc.patchProduct(a, id, dto); }
}

@Module({ controllers: [MenuController], providers: [MenuService] })
export class MenuModule {}
