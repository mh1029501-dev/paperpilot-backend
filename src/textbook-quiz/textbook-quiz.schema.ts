import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

@Schema({ timestamps: true })
export class TextbookPage {
  @Prop({ type: Types.ObjectId, ref: 'Book', required: true, index: true })
  bookId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Chapter', default: null, index: true })
  chapterId: Types.ObjectId | null;

  @Prop({ type: Number, required: true })
  pdfPageNumber: number;

  @Prop({ type: Number, default: null })
  printedPageNumber: number | null;

  @Prop({ type: String, default: '' })
  text: string;

  @Prop({ type: Boolean, default: false })
  ocrUsed: boolean;

  @Prop({ type: Number, default: 0 })
  charCount: number;
}

export type TextbookPageDocument = HydratedDocument<TextbookPage>;
export const TextbookPageSchema = SchemaFactory.createForClass(TextbookPage);
TextbookPageSchema.index({ bookId: 1, pdfPageNumber: 1 }, { unique: true });
TextbookPageSchema.index({ bookId: 1, chapterId: 1, pdfPageNumber: 1 });

@Schema({ timestamps: true })
export class TextbookTopic {
  @Prop({ type: Types.ObjectId, ref: 'Book', required: true, index: true })
  bookId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Chapter', required: true, index: true })
  chapterId: Types.ObjectId;

  @Prop({ type: Number, default: 1 })
  chapterNumber: number;

  @Prop({ type: String, default: '' })
  chapterTitle: string;

  @Prop({ type: String, required: true, trim: true })
  topicName: string;

  @Prop({ type: [String], default: [] })
  subtopics: string[];

  @Prop({ type: Number, default: 1 })
  startPdfPage: number;

  @Prop({ type: Number, default: 1 })
  endPdfPage: number;

  @Prop({ type: String, default: '' })
  summary: string;

  @Prop({ type: [Object], default: [] })
  definitions: Record<string, any>[];

  @Prop({ type: [String], default: [] })
  formulas: string[];

  @Prop({ type: [String], default: [] })
  keyConcepts: string[];

  @Prop({ type: [String], default: [] })
  examples: string[];

  @Prop({ type: [String], default: [] })
  numericalConcepts: string[];

  @Prop({ type: [String], default: [] })
  exerciseQuestions: string[];

  @Prop({ type: String, default: '' })
  rawExcerpt: string;

  @Prop({ type: [Number], default: [] })
  embedding: number[];

  @Prop({ type: Number, default: 0 })
  orderIndex: number;
}

export type TextbookTopicDocument = HydratedDocument<TextbookTopic>;
export const TextbookTopicSchema = SchemaFactory.createForClass(TextbookTopic);
TextbookTopicSchema.index({ bookId: 1, chapterId: 1, orderIndex: 1 });

@Schema({ timestamps: true })
export class ChapterGeneralAssessment {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  studentId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Book', required: true, index: true })
  bookId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Subject', default: null })
  subjectId: Types.ObjectId | null;

  @Prop({ type: String, default: '' })
  subjectName: string;

  @Prop({ type: String, default: '' })
  className: string;

  @Prop({ type: Types.ObjectId, ref: 'Chapter', required: true, index: true })
  chapterId: Types.ObjectId;

  @Prop({ type: Number, default: 1 })
  chapterNumber: number;

  @Prop({ type: String, default: '' })
  chapterTitle: string;

  @Prop({ type: Number, default: 1 })
  assessmentVersion: number;

  @Prop({ type: String, default: '' })
  contentSignature: string;

  @Prop({
    type: String,
    enum: ['PENDING_ASSESSMENT', 'IN_PROGRESS', 'COMPLETED'],
    default: 'PENDING_ASSESSMENT',
    index: true,
  })
  status: string;

  @Prop({
    type: String,
    enum: ['SELECTED_TOPICS', 'HALF_CHAPTER', 'FULL_CHAPTER'],
    default: 'FULL_CHAPTER',
  })
  coverageType: string;

  @Prop({ type: [String], default: [] })
  selectedTopics: string[];

  @Prop({ type: String, default: '' })
  savedCustomPrompt: string;

  @Prop({ type: [String], default: [] })
  savedSelectedTopics: string[];

  @Prop({ type: [Object], default: [] })
  questions: Record<string, any>[];

  @Prop({ type: Object, default: {} })
  studentAnswers: Record<string, any>;

  @Prop({ type: Number, default: 0 })
  totalQuestions: number;

  @Prop({ type: Number, default: 0 })
  correctAnswers: number;

  @Prop({ type: Number, default: 0 })
  incorrectAnswers: number;

  @Prop({ type: Number, default: 0 })
  unansweredCount: number;

  @Prop({ type: Number, default: 0 })
  overallScore: number;

  @Prop({ type: Number, default: 0 })
  timeTakenSeconds: number;

  @Prop({ type: [Object], default: [] })
  topicWiseScores: Record<string, any>[];

  @Prop({ type: [String], default: [] })
  strongTopics: string[];

  @Prop({ type: [String], default: [] })
  needsImprovementTopics: string[];

  @Prop({ type: [String], default: [] })
  weakTopics: string[];

  @Prop({ type: [Object], default: [] })
  incorrectQuestionSummary: Record<string, any>[];

  @Prop({ type: Object, default: null })
  aiLearningPlan: Record<string, any> | null;

  @Prop({ type: [Object], default: [] })
  recommendedLectures: Record<string, any>[];

  @Prop({ type: Date, default: null })
  completedAt: Date | null;

  @Prop({ type: Number, default: 0 })
  personalizedAttemptsCount: number;

  @Prop({ type: [Object], default: [] })
  improvementHistory: Record<string, any>[];
}

export type ChapterGeneralAssessmentDocument =
  HydratedDocument<ChapterGeneralAssessment>;
export const ChapterGeneralAssessmentSchema = SchemaFactory.createForClass(
  ChapterGeneralAssessment,
);
ChapterGeneralAssessmentSchema.index({
  studentId: 1,
  bookId: 1,
  chapterId: 1,
  createdAt: -1,
});