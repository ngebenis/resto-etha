import './env';
import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import request from 'supertest';
import { createApp } from '../src/bootstrap';

export const pool = new Pool({ connectionString: process.env.DATABASE_URL });

export async function startApp(): Promise<INestApplication> {
  const app = await createApp();
  await app.listen(0);
  return app;
}

/** Bersihkan data transaksi & kembalikan master data ke kondisi seed. */
export async function resetState() {
  await pool.query(`TRUNCATE stock_cost_layers, modifier_stock_items, cash_approval_requests, expense_attachments, cash_outs, consignment_entries, consignment_vendors, non_cash_costs, cash_movements, bank_reconciliations, bank_entries, bank_accounts, recipes, ready_portions, attendance_days, extra_job_bonuses, payroll_payouts, employees, expenses, goods_receipt_items, goods_receipts, purchase_order_items, purchase_orders, suppliers, stock_opnames, stock_movements, inventory_balances, ingredient_units, ingredients, inventory_categories, print_jobs, printers, sync_operations, refund_items, refunds, payments, cash_sessions, kitchen_ticket_items, kitchen_tickets, order_table_history, order_events,
    order_item_modifiers, order_items, orders, order_counters, audit_logs, refresh_tokens RESTART IDENTITY CASCADE`);
  await pool.query(`UPDATE stores SET expense_approval_limit=NULL, ready_portion_hold_minutes=30, modifier_stock_enabled=false, costing_method='AVERAGE', costing_changed_at=NULL`);
  await pool.query(`UPDATE dining_tables SET status='EMPTY'`);
  await pool.query(`UPDATE charge_rules SET is_active=false, rate_bps=0, basis='SUBTOTAL'`);
  await pool.query(`UPDATE users SET failed_login_count=0, locked_until=NULL`);
  await pool.query(`UPDATE products SET is_available=true`);
}

export class Client {
  token = '';
  constructor(private readonly app: INestApplication, readonly deviceId = randomUUID()) {}
  get http() {
    return this.app.getHttpServer();
  }
  async login(username: string, password = username === 'owner' ? 'owner123' : 'demo123') {
    const r = await request(this.http).post('/api/v1/auth/login').send({ username, password, deviceId: this.deviceId, deviceName: 'Test', deviceKind: 'POS' });
    if (r.status !== 200) throw new Error(`login ${username} gagal: ${r.status} ${JSON.stringify(r.body)}`);
    this.token = r.body.data.accessToken;
    return this;
  }
  private req(m: 'get' | 'post' | 'put' | 'patch', url: string) {
    return request(this.http)[m](`/api/v1${url}`).set('Authorization', `Bearer ${this.token}`).set('X-Device-Id', this.deviceId);
  }
  get = (url: string) => this.req('get', url);
  post = (url: string, body: object = {}) => this.req('post', url).send(body);
  put = (url: string, body: object = {}) => this.req('put', url).send(body);
  patch = (url: string, body: object = {}) => this.req('patch', url).send(body);
}

export async function tableId(n: number): Promise<string> {
  return (await pool.query('SELECT id FROM dining_tables WHERE table_number=$1', [n])).rows[0].id;
}
export async function productId(name: string): Promise<string> {
  return (await pool.query('SELECT id FROM products WHERE name=$1', [name])).rows[0].id;
}
