import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AiModule } from '../ai/ai.module';
import { AuthModule } from '../auth/auth.module';
import {
  SubjectPlaylist,
  SubjectPlaylistSchema,
} from '../playlists/playlist.schema';
import {
  TextbookPage,
  TextbookPageSchema,
  TextbookTopic,
  TextbookTopicSchema,
} from './textbook-quiz.schema';
import { TextbookQuizController } from './textbook-quiz.controller';
import { TextbookQuizService } from './textbook-quiz.service';

@Module({
  imports: [
    AiModule,
    AuthModule,
    MongooseModule.forFeature([
      { name: TextbookPage.name, schema: TextbookPageSchema },
      { name: TextbookTopic.name, schema: TextbookTopicSchema },
      { name: SubjectPlaylist.name, schema: SubjectPlaylistSchema },
    ]),
  ],
  controllers: [TextbookQuizController],
  providers: [TextbookQuizService],
  exports: [TextbookQuizService],
})
export class TextbookQuizModule {}