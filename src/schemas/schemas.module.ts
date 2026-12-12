import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import {
  User,
  UserSchema,
  StudentProfile,
  StudentProfileSchema,
  EducationBoard,
  EducationBoardSchema,
  ClassLevel,
  ClassLevelSchema,
  Subject,
  SubjectSchema,
  Book,
  BookSchema,
  Chapter,
  ChapterSchema,
  RecordedLecture,
  RecordedLectureSchema,
  LectureProgress,
  LectureProgressSchema,
  PastPaper,
  PastPaperSchema,
  PaperAnalysis,
  PaperAnalysisSchema,
  AiChatMessage,
  AiChatMessageSchema,
  QuizAttempt,
  QuizAttemptSchema,
  WeaknessReport,
  WeaknessReportSchema,
  UploadedFile,
  UploadedFileSchema,
  GeneratedPaper,
  GeneratedPaperSchema,
} from './schemas';

const modelImports = MongooseModule.forFeature([
  { name: User.name, schema: UserSchema },
  { name: StudentProfile.name, schema: StudentProfileSchema },
  { name: EducationBoard.name, schema: EducationBoardSchema },
  { name: ClassLevel.name, schema: ClassLevelSchema },
  { name: Subject.name, schema: SubjectSchema },
  { name: Book.name, schema: BookSchema },
  { name: Chapter.name, schema: ChapterSchema },
  { name: RecordedLecture.name, schema: RecordedLectureSchema },
  { name: LectureProgress.name, schema: LectureProgressSchema },
  { name: PastPaper.name, schema: PastPaperSchema },
  { name: PaperAnalysis.name, schema: PaperAnalysisSchema },
  { name: AiChatMessage.name, schema: AiChatMessageSchema },
  { name: QuizAttempt.name, schema: QuizAttemptSchema },
  { name: WeaknessReport.name, schema: WeaknessReportSchema },
  { name: UploadedFile.name, schema: UploadedFileSchema },
  { name: GeneratedPaper.name, schema: GeneratedPaperSchema },
]);

@Global()
@Module({
  imports: [modelImports],
  exports: [modelImports],
})
export class SchemasModule {}