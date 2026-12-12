import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

@Schema({ timestamps: true })
export class User {
  @Prop({ required: true, trim: true })
  fullName: string;

  @Prop({ required: true, unique: true, lowercase: true, trim: true })
  email: string;

  @Prop({ required: true })
  passwordHash: string;

  @Prop({ enum: ['STUDENT', 'ADMIN'], default: 'STUDENT' })
  role: string;

  @Prop({ default: true })
  isActive: boolean;
}
export type UserDocument = HydratedDocument<User>;
export const UserSchema = SchemaFactory.createForClass(User);

@Schema({ timestamps: true })
export class StudentProfile {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true, unique: true })
  userId: Types.ObjectId;

  @Prop({ default: '' })
  avatarUrl: string;

  @Prop({ default: 'Matric (SSC)' })
  educationLevel: string;

  @Prop({ default: 'Class 9' })
  className: string;

  @Prop({ default: 'FBISE' })
  boardName: string;

  @Prop({ type: [String], default: [] })
  subjects: string[];

  @Prop({ default: '' })
  institution: string;
}
export type StudentProfileDocument = HydratedDocument<StudentProfile>;
export const StudentProfileSchema = SchemaFactory.createForClass(StudentProfile);

@Schema({ timestamps: true })
export class EducationBoard {
  @Prop({ required: true, unique: true })
  name: string;

  @Prop({ required: true })
  shortName: string;

  @Prop({ default: true })
  isActive: boolean;
}
export type EducationBoardDocument = HydratedDocument<EducationBoard>;
export const EducationBoardSchema = SchemaFactory.createForClass(EducationBoard);

@Schema({ timestamps: true })
export class ClassLevel {
  @Prop({ required: true, unique: true })
  name: string;

  @Prop({ default: '' })
  subtitle: string;

  @Prop({ default: 1 })
  order: number;

  @Prop({ default: true })
  isActive: boolean;
}
export type ClassLevelDocument = HydratedDocument<ClassLevel>;
export const ClassLevelSchema = SchemaFactory.createForClass(ClassLevel);

@Schema({ timestamps: true })
export class Subject {
  @Prop({ required: true, trim: true })
  name: string;

  @Prop({ type: Types.ObjectId, ref: 'ClassLevel', required: true })
  classId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'EducationBoard', default: null })
  boardId: Types.ObjectId;

  @Prop({ default: '' })
  description: string;

  @Prop({ default: '' })
  bookPdfUrl: string;

  @Prop({ default: true })
  isActive: boolean;
}
export type SubjectDocument = HydratedDocument<Subject>;
export const SubjectSchema = SchemaFactory.createForClass(Subject);

@Schema({ timestamps: true })
export class Chapter {
  @Prop({ required: true })
  number: number;

  @Prop({ required: true, trim: true })
  title: string;

  @Prop({ type: Types.ObjectId, ref: 'Subject', required: true })
  subjectId: Types.ObjectId;

  @Prop({ default: '' })
  overview: string;

  @Prop({ type: [String], default: [] })
  topics: string[];

  @Prop({ type: [String], default: [] })
  importantTopics: string[];

  @Prop({ default: true })
  inShortSyllabus: boolean;
}
export type ChapterDocument = HydratedDocument<Chapter>;
export const ChapterSchema = SchemaFactory.createForClass(Chapter);

@Schema({ timestamps: true })
export class RecordedLecture {
  @Prop({ required: true, trim: true })
  title: string;

  @Prop({ default: '' })
  description: string;

  @Prop({ default: '' })
  youtubeUrl: string;

  @Prop({ default: '' })
  playlistUrl: string;

  @Prop({ default: '' })
  thumbnailUrl: string;

  @Prop({ default: '25:00' })
  duration: string;

  @Prop({ default: 'PaperPilot Faculty' })
  instructor: string;

  @Prop({ type: Types.ObjectId, ref: 'ClassLevel', required: true })
  classId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Subject', required: true })
  subjectId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Chapter', required: true })
  chapterId: Types.ObjectId;

  @Prop({ default: '' })
  topic: string;

  @Prop({ default: '' })
  notes: string;

  @Prop({ default: true })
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

  @Prop({ default: 0 })
  progressPercent: number;

  @Prop({ default: false })
  completed: boolean;

  @Prop({ default: Date.now })
  lastWatchedAt: Date;
}
export type LectureProgressDocument = HydratedDocument<LectureProgress>;
export const LectureProgressSchema = SchemaFactory.createForClass(LectureProgress);
LectureProgressSchema.index({ userId: 1, lectureId: 1 }, { unique: true });

@Schema({ timestamps: true })
export class PastPaper {
  @Prop({ required: true, trim: true })
  title: string;

  @Prop({ type: Types.ObjectId, ref: 'ClassLevel', required: true })
  classId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'EducationBoard', required: true })
  boardId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Subject', required: true })
  subjectId: Types.ObjectId;

  @Prop({ required: true, index: true })
  examYear: number;

  @Prop({ enum: ['Annual', 'Supplementary'], default: 'Annual' })
  examType: string;

  @Prop({ default: 65 })
  totalMarks: number;

  @Prop({ required: true })
  fileUrl: string;

  @Prop({ enum: ['pdf', 'image'], default: 'pdf' })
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

  @Prop({ required: true })
  fileName: string;

  @Prop({ default: '' })
  fileUrl: string;

  @Prop({ default: 'pdf' })
  fileType: string;

  @Prop({ default: 'Class 9' })
  className: string;

  @Prop({ default: 'General' })
  subject: string;

  @Prop({ default: '' })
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

  @Prop({ required: true, index: true })
  sessionId: string;

  @Prop({ default: 'Study Session' })
  sessionTitle: string;

  @Prop({ default: 'Class 9' })
  className: string;

  @Prop({ default: 'Physics' })
  subject: string;

  @Prop({ default: '' })
  chapter: string;

  @Prop({ default: '' })
  topic: string;

  @Prop({ enum: ['user', 'assistant'], required: true })
  role: string;

  @Prop({ required: true })
  content: string;
}
export type AiChatMessageDocument = HydratedDocument<AiChatMessage>;
export const AiChatMessageSchema = SchemaFactory.createForClass(AiChatMessage);

@Schema({ timestamps: true })
export class QuizAttempt {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  userId: Types.ObjectId;

  @Prop({ required: true })
  className: string;

  @Prop({ default: 'FBISE' })
  board: string;

  @Prop({ required: true })
  subject: string;

  @Prop({ default: 'All Chapters' })
  chapter: string;

  @Prop({ default: '' })
  topic: string;

  @Prop({ default: 'Medium' })
  difficulty: string;

  @Prop({ default: 'MCQs' })
  questionType: string;

  @Prop({ type: [Object], default: [] })
  questions: Record<string, any>[];

  @Prop({ required: true })
  totalQuestions: number;

  @Prop({ required: true })
  correctCount: number;

  @Prop({ required: true })
  score: number;

  @Prop({ required: true })
  totalMarks: number;

  @Prop({ required: true })
  percentage: number;

  @Prop({ default: 0 })
  timeTakenSeconds: number;
}
export type QuizAttemptDocument = HydratedDocument<QuizAttempt>;
export const QuizAttemptSchema = SchemaFactory.createForClass(QuizAttempt);

@Schema({ timestamps: true })
export class WeaknessReport {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  userId: Types.ObjectId;

  @Prop({ required: true })
  subject: string;

  @Prop({ default: '' })
  chapter: string;

  @Prop({ required: true })
  topic: string;

  @Prop({ required: true })
  accuracy: number;

  @Prop({ default: 'Needs Revision' })
  pattern: string;

  @Prop({ default: '' })
  recommendation: string;
}
export type WeaknessReportDocument = HydratedDocument<WeaknessReport>;
export const WeaknessReportSchema = SchemaFactory.createForClass(WeaknessReport);

@Schema({ timestamps: true })
export class UploadedFile {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  userId: Types.ObjectId;

  @Prop({ required: true })
  url: string;

  @Prop({ default: '' })
  publicId: string;

  @Prop({ required: true })
  originalName: string;

  @Prop({ required: true })
  mimeType: string;

  @Prop({ default: 0 })
  sizeBytes: number;

  @Prop({ default: 'past-paper' })
  category: string;
}
export type UploadedFileDocument = HydratedDocument<UploadedFile>;
export const UploadedFileSchema = SchemaFactory.createForClass(UploadedFile);

// NEW: AI Generated Papers by Admin/Teacher -> Published to Student Dashboard
@Schema({ timestamps: true })
export class GeneratedPaper {
  @Prop({ required: true, trim: true })
  title: string;

  @Prop({ required: true })
  className: string;

  @Prop({ default: 'FBISE' })
  boardName: string;

  @Prop({ required: true })
  subjectName: string;

  @Prop({ default: 'All Chapters' })
  chapters: string;

  @Prop({ default: 65 })
  totalMarks: number;

  @Prop({ default: '2 Hours 30 Mins' })
  timeAllowed: string;

  @Prop({ default: 12 })
  mcqCount: number;

  @Prop({ default: 10 })
  shortCount: number;

  @Prop({ default: 3 })
  longCount: number;

  @Prop({ default: '' })
  teacherPrompt: string;

  @Prop({ type: Object, required: true })
  paperContent: Record<string, any>;

  @Prop({ default: true })
  isPublished: boolean;
}
export type GeneratedPaperDocument = HydratedDocument<GeneratedPaper>;
export const GeneratedPaperSchema = SchemaFactory.createForClass(GeneratedPaper);