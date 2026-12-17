export const TABLE_STATUS = ['EMPTY', 'OCCUPIED', 'WAITING_PAYMENT', 'DISABLED'] as const;
export type TableStatus = (typeof TABLE_STATUS)[number];

export const TABLE_SHAPE = ['ROUND', 'SQUARE', 'RECT'] as const;
export type TableShape = (typeof TABLE_SHAPE)[number];

export const ORDER_STATUS = ['OPEN', 'WAITING_PAYMENT', 'PAID', 'CANCELLED', 'MERGED'] as const;
export type OrderStatus = (typeof ORDER_STATUS)[number];

export const ITEM_STATUS = ['DRAFT', 'NEW', 'PREPARING', 'READY', 'SERVED', 'CANCELLED'] as const;
export type ItemStatus = (typeof ITEM_STATUS)[number];

export const KITCHEN_ITEM_STATUS = ['NEW', 'PREPARING', 'READY', 'SERVED', 'CANCELLED'] as const;

export const PAYMENT_METHOD = ['CASH', 'QRIS_STATIC'] as const;
export type PaymentMethod = (typeof PAYMENT_METHOD)[number];

export const PAYMENT_STATUS = ['PENDING_VERIFICATION', 'VERIFIED', 'REJECTED'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUS)[number];

/** Permission codes. Backend enforces them; frontend only uses them to hide UI. */
export const PERMISSIONS = [
  'user.manage',
  'role.manage',
  'device.manage',
  'table.view',
  'table.layout.edit',
  'table.manage',
  'menu.view',
  'menu.manage',
  'order.create',
  'order.update',
  'order.cancel_item',
  'order.discount',
  'order.move_table',
  'order.split_merge',
  'order.refund',
  'kitchen.view',
  'kitchen.update',
  'payment.cash',
  'payment.qris.verify',
  'cash_session.manage',
  'report.view',
  'audit.view',
  'printer.manage',
  'print.reprint',
  'inventory.view',
  'inventory.manage',
  'inventory.waste',
  'inventory.approve',
  'inventory.costing',
  'expense.create',
  'expense.approve',
  'hr.view',
  'hr.manage',
  'payroll.pay',
  'cash.movement',
  'cash.approve',
  'bank.view',
  'bank.manage',
  'consignment.record',
  'consignment.manage',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const WS_EVENTS = {
  TABLE_LAYOUT_UPDATED: 'table.layout.updated',
  TABLE_STATUS_CHANGED: 'table.status.changed',
  ORDER_CREATED: 'order.created',
  ORDER_UPDATED: 'order.updated',
  ORDER_ITEM_ADDED: 'order.item.added',
  ORDER_ITEM_CANCELLED: 'order.item.cancelled',
  ORDER_CLOSED: 'order.closed',
  KITCHEN_TICKET_CREATED: 'kitchen.ticket.created',
  KITCHEN_ITEM_STATUS_CHANGED: 'kitchen.item.status.changed',
  PAYMENT_VERIFIED: 'payment.verified',
  PRINT_JOB_CHANGED: 'print.job.changed',
} as const;

export interface WsEnvelope<T = unknown> {
  eventId: string;
  eventType: string;
  occurredAt: string;
  storeId: string;
  entityId: string;
  version?: number;
  payload: T;
}

export interface ApiOk<T> {
  success: true;
  data: T;
  meta: { requestId: string };
}
export interface ApiErr {
  success: false;
  error: { code: string; message: string; details?: unknown[] };
  meta: { requestId: string };
}

// ===== Sinkronisasi offline =====
export const SYNC_OP_TYPES = ['ORDER_OPEN', 'ITEM_ADD', 'ITEM_UPDATE', 'ITEM_CANCEL_DRAFT'] as const;
export type SyncOpType = (typeof SYNC_OP_TYPES)[number];

export interface SyncOperation {
  operationId: string;
  type: SyncOpType;
  entityId: string;
  payload: Record<string, unknown>;
  createdAtDevice: string;
}
/** APPLIED/DUPLICATE: selesai. CONFLICT/REJECTED: perlu keputusan user. BLOCKED: menunggu operasi sebelumnya untuk order yang sama. RETRY: gagal sementara. */
export type SyncStatus = 'APPLIED' | 'DUPLICATE' | 'CONFLICT' | 'REJECTED' | 'BLOCKED' | 'RETRY';
export interface SyncResult {
  operationId: string;
  status: SyncStatus;
  code?: string;
  message?: string;
  details?: unknown[];
}
