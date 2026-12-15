import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/index.js';
import { ConnectionsModule } from '../connections/index.js';
import { IngestionController } from './ingestion.controller.js';
import { IngestionService } from './ingestion.service.js';
import { SyncQueue } from './sync-queue.js';

@Module({
  imports: [AuditModule, ConnectionsModule],
  controllers: [IngestionController],
  providers: [IngestionService, SyncQueue],
})
export class IngestionModule {}
