import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/index.js';
import { ConnectionsModule } from '../connections/index.js';
import { RecommendationsController } from './recommendations.controller.js';
import { RecommendationsService } from './recommendations.service.js';
import { ScanQueue } from './scan-queue.js';

@Module({
  imports: [AuditModule, ConnectionsModule],
  controllers: [RecommendationsController],
  providers: [RecommendationsService, ScanQueue],
})
export class RecommendationsModule {}
