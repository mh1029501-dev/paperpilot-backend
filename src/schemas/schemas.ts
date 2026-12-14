import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

@Schema({ timestamps: true })
export class User {
  @Prop({ type: String, required: true, trim: true })
  fullName: string;

  @Prop({ type: String, required: true, unique: true, lowercase: true, trim: true })
  email: string;

  @Prop({ type: String, required: true })
  passwordHash: string;

  @Prop({ type: String, enum: ['STUDENT', 'ADMIN'], default: 'STUDENT' })
  role: string;

  @Prop({ type: Boolean, default: true })
  isActive: boolean;
}
export type UserDocument = HydratedDocument<User>;
export const UserSchema = SchemaFactory.createForClass(User);

@Schema({ timestamps: true })
export class StudentProfile {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true, unique: true })
  userId: Types.ObjectId;

  @Prop({ type: String, default: '' })
  avatarUrl: string;

  @Prop({ type: String, default: 'Matric (SSC)' })
  educationLevel: string;

  @Prop({ type: String, default: 'Class 9' })
  className: string;

  @Prop({ type: String, default: 'FBISE' })
  boardName: string;

  @Prop({ type: [String], default: [] })
  subjects: string[];

  @Prop({ type: String, default: '' })
  institution: string;
}
export type StudentProfileDocument = HydratedDocument<StudentProfile>;
export const StudentProfileSchema = SchemaFactory.createForClass(StudentProfile);

@Schema({ timestamps: true })
export class EducationBoard {
  @Prop({ type: String, required: true, unique: true })
  name: string;

  @Prop({ type: String, required: true })
  shortName: string;

  @Prop({ type: Boolean, default: true })
  isActive: boolean;
}
export type EducationBoardDocument = HydratedDocument<EducationBoard>;
export const EducationBoardSchema = SchemaFactory.createForClass(EducationBoard);

@Schema({ timestamps: true })
export class ClassLevel {
  @Prop({ type: String, required: true, unique: true })
  name: string;

  @Prop({ type: String, default: '' })
  subtitle: string;

  @Prop({ type: Number, default: 1 })
  order: number;

  @Prop({ type: Boolean, default: true })
  isActive: boolean;
}
export type ClassLevelDocument = HydratedDocument<ClassLevel>;
export const ClassLevelSchema = SchemaFactory.createForClass(ClassLevel);

@Schema({ timestamps: true })
export class Subject {
  @Prop({ type: String, required: true, trim: true })
  name: string;

  @Prop({ type: Types.ObjectId, ref: 'ClassLevel', required: true })
  classId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'EducationBoard', default: null })
  boardId: Types.ObjectId;

  @Prop({ type: String, default: '' })
  description: string;

  @Prop({ type: String, default: '' })
  bookPdfUrl: string;

  @Prop({ type: Boolean, default: true })
  isActive: boolean;
}
export type SubjectDocument = HydratedDocument<Subject>;
export const SubjectSchema = SchemaFactory.createForClass(Subject);

@Schema({ timestamps: true })
export class Book {
  @Prop({ type: String, required: true, trim: true })
  title: string;

  @Prop({ type: String, default: '' })
  author: string;

  @Prop({ type: String, default: '' })
  edition: string;

  @Prop({ type: String, default: '' })
  description: string;

  @Prop({ type: Types.ObjectId, ref: 'ClassLevel', required: true, index: true })
  classId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Subject', required: true, index: true })
  subjectId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'EducationBoard', default: null })
  boardId: Types.ObjectId | null;

  @Prop({ type: String, required: true })
  pdfUrl: string;

  @Prop({ type: String, default: '' })
  cloudinaryPublicId: string;

  @Prop({ type: String, default: '' })
  originalFileName: string;

  @Prop({ type: Number, default: 0 })
  fileSizeBytes: number;

  @Prop({ type: Number, default: 0 })
  totalPages: number;

  @Prop({ type: Number, default: 0 })
  totalChapters: number;

  @Prop({
    type: String,
    enum: ['PENDING', 'EXTRACTED', 'FAILED'],
    default: 'PENDING',
  })
  extractionStatus: string;

  @Prop({ type: String, default: '' })
  extractionError: string;

  @Prop({
    type: String,
    enum: [
      'UPLOADED',
      'PROCESSING',
      'EXTRACTING_PAGES',
      'DETECTING_CHAPTERS',
      'EXTRACTING_TOPICS',
      'GENERATING_EMBEDDINGS',
      'COMPLETED',
      'FAILED',
    ],
    default: 'UPLOADED',
  })
  processingStatus: string;

  @Prop({ type: Number, default: 0 })
  processingProgress: number;

  @Prop({ type: String, default: '' })
  processingMessage: string;

  @Prop({ type: Boolean, default: false })
  embeddingsReady: boolean;

  @Prop({ type: Date, default: null })
  processedAt: Date | null;

  @Prop({ type: Boolean, default: true })
  isPublished: boolean;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  uploadedBy: Types.ObjectId | null;
}
export type BookDocument = HydratedDocument<Book>;
export const BookSchema = SchemaFactory.createForClass(Book);

@Schema({ timestamps: true })
export class Chapter {
  @Prop({ type: Number, required: true })
  number: number;

  @Prop({ type: String, required: true, trim: true })
  title: string;

  @Prop({ type: Types.ObjectId, ref: 'Subject', required: true })
  subjectId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Book', default: null, index: true })
  bookId: Types.ObjectId | null;

  @Prop({ type: String, default: '' })
  overview: string;

  @Prop({ type: String, default: '' })
  rawText: string;

  @Prop({ type: String, default: '' })
  pageRange: string;

  @Prop({ type: Number, default: 0 })
  startPdfPage: number;

  @Prop({ type: Number, default: 0 })
  endPdfPage: number;

  @Prop({ type: Number, default: 0 })
  printedStartPage: number;

  @Prop({ type: Number, default: 0 })
  printedEndPage: number;

  @Prop({ type: Number, default: 0 })
  totalChapterPages: number;

  @Prop({ type: Boolean, default: false })
  pageRangeVerified: boolean;

  @Prop({ type: Boolean, default: false })
  topicsExtracted: boolean;

  @Prop({ type: [String], default: [] })
  topics: string[];

  @Prop({ type: [String], default: [] })
  importantTopics: string[];

  @Prop({ type: Boolean, default: true })
  inShortSyllabus: boolean;

  @Prop({ type: Object, default: null })
  aiAnalysis: Record<string, any> | null;

  @Prop({
    type: String,
    enum: ['PENDING', 'DRAFT', 'APPROVED'],
    default: 'PENDING',
  })
  analysisStatus: string;

  @Prop({ type: Boolean, default: false })
  isAnalysisPublished: boolean;

  @Prop({ type: Date, default: null })
  analyzedAt: Date | null;

  @Prop({ type: Date, default: null })
  approvedAt: Date | null;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  approvedBy: Types.ObjectId | null;
}
export type ChapterDocument = HydratedDocument<Chapter>;
export const ChapterSchema = SchemaFactory.createForClass(Chapter);

@Schema({ timestamps: true })
export class RecordedLecture {
  @Prop({ type: String, required: true, trim: true })
  title: string;

  @Prop({ type: String, default: '' })
  description: string;

  @Prop({ type: String, default: '' })
  youtubeUrl: string;

  @Prop({ type: String, default: '' })
  videoUrl: string;

  @Prop({ type: String, default: '' })
  cloudinaryPublicId: string;

  @Prop({ type: String, enum: ['YOUTUBE', 'UPLOAD', 'URL'], default: 'YOUTUBE' })
  videoSource: string;

  @Prop({ type: String, default: '' })
  playlistUrl: string;

  @Prop({ type: String, default: '' })
  thumbnailUrl: string;

  @Prop({ type: String, default: '25:00' })
  duration: string;

  @Prop({ type: String, default: 'PaperPilot Faculty' })
  instructor: string;

  @Prop({ type: Types.ObjectId, ref: 'ClassLevel', required: true })
  classId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Subject', required: true })
  subjectId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Chapter', required: true })
  chapterId: Types.ObjectId;

  @Prop({ type: String, default: '' })
  topic: string;

  @Prop({ type: String, default: '' })
  notes: string;

  @Prop({ type: Boolean, default: true })
  isPublished: boolean;
}
export type RecordedLectureDocument = HydratedDocument<RecordedLecture>;
export const RecordedLectureSchema = SchemaFactory.createForClass(RecordedLecture);

@Schema({ timestamps: true })
export class LectureProgress {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  userId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'RecordedLecture', required: true })
  lectureId: Types.ObjectId;

  @Prop({ type: Number, default: 0 })
  progressPercent: number;

  @Prop({ type: Boolean, default: false })
  completed: boolean;

  @Prop({ type: Date, default: Date.now })
  lastWatchedAt: Date;
}
export type LectureProgressDocument = HydratedDocument<LectureProgress>;
export const LectureProgressSchema = SchemaFactory.createForClass(LectureProgress);
LectureProgressSchema.index({ userId: 1, lectureId: 1 }, { unique: true });

@Schema({ timestamps: true })
export class PastPaper {
  @Prop({ type: String, required: true, trim: true })
  title: string;

  @Prop({ type: Types.ObjectId, ref: 'ClassLevel', required: true })
  classId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'EducationBoard', required: true })
  boardId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Subject', required: true })
  subjectId: Types.ObjectId;

  @Prop({ type: Number, required: true, index: true })
  examYear: number;

  @Prop({ type: String, enum: ['Annual', 'Supplementary'], default: 'Annual' })
  examType: string;

  @Prop({ type: Number, default: 65 })
  totalMarks: number;

  @Prop({ type: String, required: true })
  fileUrl: string;

  @Prop({ type: String, enum: ['pdf', 'image'], default: 'pdf' })
  fileType: string;

  @Prop({ type: Object, default: null })
  aiAnalysis: Record<string, any> | null;
}
export type PastPaperDocument = HydratedDocument<PastPaper>;
export const PastPaperSchema = SchemaFactory.createForClass(PastPaper);

@Schema({ timestamps: true })
export class PaperAnalysis {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  userId: Types.ObjectId;

  @Prop({ type: String, required: true })
  fileName: string;

  @Prop({ type: String, default: '' })
  fileUrl: string;

  @Prop({ type: String, default: 'pdf' })
  fileType: string;

  @Prop({ type: String, default: 'Class 9' })
  className: string;

  @Prop({ type: String, default: 'General' })
  subject: string;

  @Prop({ type: String, default: '' })
  summary: string;

  @Prop({ type: [Object], default: [] })
  repeatedQuestions: Record<string, any>[];

  @Prop({ type: [Object], default: [] })
  importantTopics: Record<string, any>[];

  @Prop({ type: [String], default: [] })
  recommendations: string[];
}
export type PaperAnalysisDocument = HydratedDocument<PaperAnalysis>;
export const PaperAnalysisSchema = SchemaFactory.createForClass(PaperAnalysis);

@Schema({ timestamps: true })
export class AiChatMessage {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  userId: Types.ObjectId;

  @Prop({ type: String, required: true, index: true })
  sessionId: string;

  @Prop({ type: String, default: 'Study Session' })
  sessionTitle: string;

  @Prop({ type: String, default: 'Class 9' })
  className: string;

  @Prop({ type: String, default: 'Physics' })
  subject: string;

  @Prop({ type: String, default: '' })
  chapter: string;

  @Prop({ type: String, default: '' })
  topic: string;

  @Prop({ type: String, enum: ['user', 'assistant'], required: true })
  role: string;

  @Prop({ type: String, required: true })
  content: string;
}
export type AiChatMessageDocument = HydratedDocument<AiChatMessage>;
export const AiChatMessageSchema = SchemaFactory.createForClass(AiChatMessage);

@Schema({ timestamps: true })
export class QuizAttempt {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  userId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Book', default: null })
  bookId: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, ref: 'Chapter', default: null })
  chapterId: Types.ObjectId | null;

  @Prop({ type: String, required: true })
  className: string;

  @Prop({ type: String, default: 'FBISE' })
  board: string;

  @Prop({ type: String, required: true })
  subject: string;

  @Prop({ type: String, default: 'All Chapters' })
  chapter: string;

  @Prop({ type: Number, default: null })
  chapterNumber: number | null;

  @Prop({ type: String, default: '' })
  topic: string;

  @Prop({ type: String, default: '' })
  customPrompt: string;

  @Prop({ type: String, default: 'Medium' })
  difficulty: string;

  @Prop({ type: String, default: 'MCQs' })
  questionType: string;

  @Prop({ type: [Object], default: [] })
  questions: Record<string, any>[];

  @Prop({ type: Number, required: true })
  totalQuestions: number;

  @Prop({ type: Number, required: true })
  correctCount: number;

  @Prop({ type: Number, default: 0 })
  unansweredCount: number;

  @Prop({ type: Number, required: true })
  score: number;

  @Prop({ type: Number, required: true })
  totalMarks: number;

  @Prop({ type: Number, required: true })
  percentage: number;

  @Prop({ type: Number, default: 0 })
  timeTakenSeconds: number;

  @Prop({
    type: String,
    enum: ['Beginner', 'Intermediate', 'Advanced'],
    default: 'Beginner',
  })
  learningLevel: string;

  @Prop({ type: [Object], default: [] })
  chapterBreakdown: Record<string, any>[];

  @Prop({ type: [Object], default: [] })
  topicBreakdown: Record<string, any>[];

  @Prop({ type: [String], default: [] })
  strongTopics: string[];

  @Prop({ type: [String], default: [] })
  weakTopics: string[];

  @Prop({ type: String, default: '' })
  aiFeedback: string;

  @Prop({ type: [Object], default: [] })
  recommendedLectures: Record<string, any>[];

  @Prop({ type: Number, default: null })
  previousScore: number | null;

  @Prop({ type: Number, default: null })
  improvementDelta: number | null;

  @Prop({ type: Boolean, default: false })
  isAdaptive: boolean;

  @Prop({ type: String, default: '' })
  adaptiveMode: string;

  @Prop({ type: [Object], default: [] })
  skillBreakdown: Record<string, any>[];

  @Prop({ type: Object, default: null })
  comparisonMeta: Record<string, any> | null;

  @Prop({ type: String, default: 'AI_QUIZ' })
  sourceType: string;

  @Prop({ type: Types.ObjectId, ref: 'GeneratedPaper', default: null })
  paperId: Types.ObjectId | null;
}
export type QuizAttemptDocument = HydratedDocument<QuizAttempt>;
export const QuizAttemptSchema = SchemaFactory.createForClass(QuizAttempt);

@Schema({ timestamps: true })
export class WeaknessReport {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  userId: Types.ObjectId;

  @Prop({ type: String, default: 'Class 9' })
  className: string;

  @Prop({ type: String, required: true })
  subject: string;

  @Prop({ type: String, default: '' })
  chapter: string;

  @Prop({ type: String, required: true })
  topic: string;

  @Prop({ type: Number, required: true })
  accuracy: number;

  @Prop({ type: Number, default: 0 })
  questionsAttempted: number;

  @Prop({ type: Number, default: 0 })
  correctCount: number;

  @Prop({ type: Number, default: 0 })
  wrongCount: number;

  @Prop({ type: String, enum: ['Weak', 'Moderate', 'Strong'], default: 'Weak' })
  status: string;

  @Prop({ type: Number, default: 0 })
  priorityScore: number;

  @Prop({ type: String, default: 'Needs Revision' })
  pattern: string;

  @Prop({ type: String, default: '' })
  recommendation: string;

  @Prop({ type: Date, default: Date.now })
  lastTestedAt: Date;
}
export type WeaknessReportDocument = HydratedDocument<WeaknessReport>;
export const WeaknessReportSchema = SchemaFactory.createForClass(WeaknessReport);

@Schema({ timestamps: true })
export class UploadedFile {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  userId: Types.ObjectId;

  @Prop({ type: String, required: true })
  url: string;

  @Prop({ type: String, default: '' })
  publicId: string;

  @Prop({ type: String, required: true })
  originalName: string;

  @Prop({ type: String, required: true })
  mimeType: string;

  @Prop({ type: Number, default: 0 })
  sizeBytes: number;

  @Prop({ type: String, default: 'past-paper' })
  category: string;
}
export type UploadedFileDocument = HydratedDocument<UploadedFile>;
export const UploadedFileSchema = SchemaFactory.createForClass(UploadedFile);

@Schema({ timestamps: true })
export class GeneratedPaper {
  @Prop({ type: Types.ObjectId, ref: 'User', default: null, index: true })
  userId: Types.ObjectId | null;

  @Prop({ type: String, required: true, trim: true })
  title: string;

  @Prop({ type: String, required: true })
  className: string;

  @Prop({ type: String, default: 'FBISE' })
  boardName: string;

  @Prop({ type: String, required: true })
  subjectName: string;

  @Prop({ type: String, default: 'All Chapters' })
  chapters: string;

  @Prop({
    type: String,
    enum: [
      'BOARD_PATTERN',
      'SHORT_SYLLABUS',
      'CHAPTER_WISE',
      'WEAK_TOPICS_FOCUS',
      'FULL_BOOK_MOCK',
    ],
    default: 'BOARD_PATTERN',
  })
  category: string;

  @Prop({ type: String, enum: ['EASY', 'MEDIUM', 'HARD'], default: 'MEDIUM' })
  difficulty: string;

  @Prop({ type: Number, default: 65 })
  totalMarks: number;

  @Prop({ type: String, default: '2 Hours 30 Mins' })
  timeAllowed: string;

  @Prop({ type: Number, default: 12 })
  mcqCount: number;

  @Prop({ type: Number, default: 10 })
  shortCount: number;

  @Prop({ type: Number, default: 3 })
  longCount: number;

  @Prop({ type: String, default: '' })
  teacherPrompt: string;

  @Prop({ type: Object, required: true })
  paperContent: Record<string, any>;

  @Prop({ type: Boolean, default: false })
  isPersonalized: boolean;

  @Prop({ type: Object, default: null })
  personalizationMeta: Record<string, any> | null;

  @Prop({ type: Object, default: null })
  syllabusValidation: Record<string, any> | null;

  @Prop({ type: Boolean, default: true })
  isPublished: boolean;
}
export type GeneratedPaperDocument = HydratedDocument<GeneratedPaper>;
export const GeneratedPaperSchema = SchemaFactory.createForClass(GeneratedPaper);