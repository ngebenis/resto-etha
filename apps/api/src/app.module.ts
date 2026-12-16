import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { AllExceptionsFilter, EnvelopeInterceptor, RequestIdMiddleware } from './common/envelope';
import { AuthGuard } from './common/auth.guard';
import { CoreModule } from './common/core.module';
import { AuthModule } from './modules/auth/auth.module';
import { HealthModule } from './modules/health/health.module';
import { KitchenModule } from './modules/kitchen/kitchen.module';
import { MenuModule } from './modules/menu/menu.module';
import { OrdersModule } from './modules/orders/orders.module';
import { ExpensesModule } from './modules/expenses/expenses.module';
import { RecipesModule } from './modules/recipes/recipes.module';
import { InventoryModule } from './modules/inventory/inventory.module';
import { PurchasingModule } from './modules/inventory/purchasing.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { PrintingModule } from './modules/printing/printing.module';
import { PayrollModule } from './modules/payroll/payroll.module';
import { AdminModule } from './modules/admin/admin.module';
import { ReportsModule } from './modules/reports/reports.module';
import { RefundsModule } from './modules/refunds/refunds.module';
import { SyncModule } from './modules/sync/sync.module';
import { CashflowModule } from './modules/cashflow/cashflow.module';
import { NonCashModule } from './modules/expenses/non-cash.module';
import { ConsignmentModule } from './modules/consignment/consignment.module';
import { TablesModule } from './modules/tables/tables.module';

@Module({
  imports: [CoreModule, AuthModule, HealthModule, TablesModule, MenuModule, OrdersModule, KitchenModule, PaymentsModule, RefundsModule, SyncModule, PrintingModule, InventoryModule, RecipesModule, PurchasingModule, ExpensesModule, ReportsModule, AdminModule, PayrollModule, CashflowModule, NonCashModule, ConsignmentModule],
  providers: [
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_INTERCEPTOR, useClass: EnvelopeInterceptor },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(RequestIdMiddleware).forRoutes('*path');
  }
}
