import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/index.js';
import { CheckQueue } from './check-queue.js';
import { ConnectionsController } from './connections.controller.js';
import { ConnectionsService } from './connections.service.js';

@Module({
  imports: [AuditModule],
  controllers: [ConnectionsController],
  providers: [ConnectionsService, CheckQueue],
  exports: [ConnectionsService],
})
export class ConnectionsModule {}
