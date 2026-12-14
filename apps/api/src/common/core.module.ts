import { Global, Module } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { AuditService } from './audit.service';
import { EventsGateway } from './events.gateway';

@Global()
@Module({ providers: [DbService, AuditService, EventsGateway], exports: [DbService, AuditService, EventsGateway] })
export class CoreModule {}
