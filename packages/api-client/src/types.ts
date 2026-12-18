import type { ChargeLine, ItemStatus, OrderStatus, PaymentMethod, PaymentStatus, TableShape, TableStatus } from '@resto/shared';

export interface Session {
  accessToken: string;
  refreshToken: string;
}
export interface Me {
  id: string;
  username: string;
  fullName: string;
  storeId: string;
  permissions: string[];
}
export interface DiningTable {
  id: string;
  tableNumber: number;
  /** Label tampil, mis. "2A", "1T". */
  tableLabel: string;
  name: string | null;
  areaId: string;
  capacity: number | null;
  shape: TableShape;
  positionX: number;
  positionY: number;
  width: number;
  height: number;
  status: TableStatus;
  layoutVersion: number;
  activeOrderId: string | null;
  activeOrderTotal: number | null;
  /** Jumlah order aktif di meja ini (>1 jika tagihan dipisah). */
  activeOrderCount?: number;
}
export interface Layout {
  revision: number;
  areas: { id: string; name: string }[];
  tables: DiningTable[];
}
export interface LayoutItemInput {
  id: string;
  positionX: number;
  positionY: number;
  width: number;
  height: number;
  shape: TableShape;
}
export interface Category {
  id: string;
  name: string;
  sortOrder: number;
}
export interface Product {
  id: string;
  categoryId: string;
  sku: string | null;
  name: string;
  description: string;
  price: number;
  isAvailable: boolean;
  isSample: boolean;
  /** Stasiun dapur yang membuat produk ini. */
  stationId?: string | null;
}
export interface Catalog {
  categories: Category[];
  products: Product[];
  charges: import('@resto/shared').ChargeRule[];
  modifierGroups?: ModifierGroup[];
}
export interface ModifierGroup {
  id: string;
  name: string;
  minSelect: number;
  maxSelect: number;
  modifiers: { id: string; name: string; priceDelta: number; isActive: boolean }[];
  productIds: string[];
}
export interface OrderItem {
  id: string;
  productId: string;
  name: string;
  unitPrice: number;
  quantity: number;
  note: string | null;
  status: 'DRAFT' | 'SENT' | 'CANCELLED';
  lineTotal: number;
  cancelReason: string | null;
  kitchenStatus: ItemStatus | null;
  refundedQty: number;
  priceFlag: 'OFFLINE_PRICE_DIFFERS' | null;
  modifiers: { id: string; name: string; priceDelta: number }[];
}
export interface Payment {
  id: string;
  orderId: string;
  method: PaymentMethod;
  status: PaymentStatus;
  amount: number;
  tenderedAmount: number | null;
  changeAmount: number | null;
  reference: string | null;
}
export interface Order {
  id: string;
  orderNo: string;
  tableId: string | null;
  tableNumber: number | null;
  tableLabel?: string | null;
  status: OrderStatus;
  guestCount: number | null;
  note: string | null;
  subtotal: number;
  discount: number;
  serviceAmount: number;
  taxAmount: number;
  total: number;
  charges: ChargeLine[];
  refundedAmount: number;
  version: number;
  items: OrderItem[];
  payments: Payment[];
  refunds: Refund[];
  /** true bila order dibuat/diubah di perangkat dan belum tersinkron (nilai total = estimasi). */
  local?: boolean;
}

export interface Refund {
  id: string;
  method: PaymentMethod;
  amount: number;
  reason: string;
  reference: string | null;
  createdAt: string;
  byName: string;
}
export interface OrderSummary {
  id: string;
  orderNo: string;
  tableNumber: number | null;
  tableLabel?: string | null;
  status: OrderStatus;
  total: number;
  refundedAmount: number;
  createdAt: string;
}
export interface CashSession {
  id: string;
  openedAt: string;
  openingCash: number;
  cashSales: number;
  cashRefunds: number;
  cashExpenses: number;
  cashPayroll: number;
  /** Uang masuk laci (tarik ATM, modal, dll) yang dicatat manager. */
  cashIn: number;
  /** Tunai dari laci yang dibayarkan ke penitip (mis. penjual krupuk). */
  cashConsignment: number;
  cashOut: number;
  expectedCash: number;
}
export interface KitchenTicketItem {
  id: string;
  orderItemId: string;
  name: string;
  quantity: number;
  note: string | null;
  status: 'NEW' | 'PREPARING' | 'READY' | 'SERVED' | 'CANCELLED';
  cancelReason: string | null;
  modifiers: string[];
}
export interface KitchenTicket {
  id: string;
  batchNo: number;
  additional: boolean;
  createdAt: string;
  stationId: string;
  orderId: string;
  orderNo: string;
  tableNumber: number | null;
  tableLabel?: string | null;
  items: KitchenTicketItem[];
}
