import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module';
import { AiModule } from '../ai/ai.module';
import {
  SubjectPlaylist,
  SubjectPlaylistSchema,
} from '../playlists/playlist.schema';
import {
  StudentChapterProfile,
  StudentChapterProfileSchema,
} from './adaptive.schema';
import { AdaptiveController } from './adaptive.controller';
import { AdaptiveService } from './adaptive.service';

@Module({
  imports: [
    AuthModule,
    AiModule,
    MongooseModule.forFeature([
      { name: StudentChapterProfile.name, schema: StudentChapterProfileSchema },
      { name: SubjectPlaylist.name, schema: SubjectPlaylistSchema },
    ]),
  ],
  controllers: [AdaptiveController],
  providers: [AdaptiveService],
  exports: [AdaptiveService],
})
export class AdaptiveModule {}