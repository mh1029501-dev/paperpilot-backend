import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AiModule } from '../ai/ai.module';
import { StudyAssistantModule } from '../study-assistant/study-assistant.module';
import {
  Book,
  BookSchema,
  Chapter,
  ChapterSchema,
  ClassLevel,
  ClassLevelSchema,
  QuizAttempt,
  QuizAttemptSchema,
  RecordedLecture,
  RecordedLectureSchema,
  Subject,
  SubjectSchema,
  WeaknessReport,
  WeaknessReportSchema,
} from '../schemas/schemas';
import {
  SubjectPlaylist,
  SubjectPlaylistSchema,
} from '../playlists/playlist.schema';
import {
  ChapterGeneralAssessment,
  ChapterGeneralAssessmentSchema,
  TextbookPage,
  TextbookPageSchema,
  TextbookTopic,
  TextbookTopicSchema,
} from './textbook-quiz.schema';
import { TextbookQuizService } from './textbook-quiz.service';
import { TextbookQuizController } from './textbook-quiz.controller';
import { GeneralAssessmentService } from './general-assessment.service';
import { GeneralAssessmentController } from './general-assessment.controller';

@Module({
  imports: [
    AiModule,
    StudyAssistantModule,
    MongooseModule.forFeature([
      { name: Book.name, schema: BookSchema },
      { name: Chapter.name, schema: ChapterSchema },
      { name: ClassLevel.name, schema: ClassLevelSchema },
      { name: Subject.name, schema: SubjectSchema },
      { name: QuizAttempt.name, schema: QuizAttemptSchema },
      { name: WeaknessReport.name, schema: WeaknessReportSchema },
      { name: RecordedLecture.name, schema: RecordedLectureSchema },
      { name: SubjectPlaylist.name, schema: SubjectPlaylistSchema },
      { name: TextbookPage.name, schema: TextbookPageSchema },
      { name: TextbookTopic.name, schema: TextbookTopicSchema },
      {
        name: ChapterGeneralAssessment.name,
        schema: ChapterGeneralAssessmentSchema,
      },
    ]),
  ],
  controllers: [TextbookQuizController, GeneralAssessmentController],
  providers: [TextbookQuizService, GeneralAssessmentService],
  exports: [TextbookQuizService, GeneralAssessmentService],
})
export class TextbookQuizModule { }