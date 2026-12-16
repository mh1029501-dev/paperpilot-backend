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
} from '../textbook-quiz/textbook-quiz.schema';
import {
    StudyTutorMessage,
    StudyTutorMessageSchema,
    TextbookChunk,
    TextbookChunkSchema,
    TextbookExercise,
    TextbookExerciseSchema,
} from './study-assistant.schema';
import { TextbookSyncService } from './textbook-sync.service';
import { StudyAssistantService } from './study-assistant.service';
import { StudyAssistantController } from './study-assistant.controller';

@Module({
    imports: [
        AiModule,
        AuthModule,
        MongooseModule.forFeature([
            { name: SubjectPlaylist.name, schema: SubjectPlaylistSchema },
            { name: TextbookPage.name, schema: TextbookPageSchema },
            { name: TextbookTopic.name, schema: TextbookTopicSchema },
            { name: TextbookChunk.name, schema: TextbookChunkSchema },
            { name: TextbookExercise.name, schema: TextbookExerciseSchema },
            { name: StudyTutorMessage.name, schema: StudyTutorMessageSchema },
        ]),
    ],
    controllers: [StudyAssistantController],
    providers: [TextbookSyncService, StudyAssistantService],
    exports: [TextbookSyncService, StudyAssistantService],
})
export class StudyAssistantModule { }