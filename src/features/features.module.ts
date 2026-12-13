import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AdaptiveModule } from '../adaptive/adaptive.module';
import { FeaturesController } from './features.controller';
import { FeaturesService } from './features.service';

@Module({
  imports: [AuthModule, AdaptiveModule],
  controllers: [FeaturesController],
  providers: [FeaturesService],
})
export class FeaturesModule {}