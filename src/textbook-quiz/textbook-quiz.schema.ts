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
  isScanned: boolean;

  @Prop({ type: Boolean, default: false })
  ocrCompleted: boolean;

  @Prop({ type: [Number], default: [] })
  embedding: number[];
}

export type TextbookPageDocument = HydratedDocument<TextbookPage>;
export const TextbookPageSchema = SchemaFactory.createForClass(TextbookPage);
TextbookPageSchema.index({ bookId: 1, pdfPageNumber: 1 }, { unique: true });

@Schema({ timestamps: true })
export class TextbookTopic {
  @Prop({ type: Types.ObjectId, ref: 'Book', required: true, index: true })
  bookId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Chapter', required: true, index: true })
  chapterId: Types.ObjectId;

  @Prop({ type: Number, default: 1 })
  order: number;

  @Prop({ type: String, required: true, trim: true })
  topicName: string;

  @Prop({ type: [String], default: [] })
  subtopics: string[];

  @Prop({ type: Number, default: 1 })
  startPdfPage: number;

  @Prop({ type: Number, default: 1 })
  endPdfPage: number;

  @Prop({ type: String, default: '' })
  content: string;

  @Prop({ type: [Object], default: [] })
  definitions: { term: string; definition: string; pdfPage?: number }[];

  @Prop({ type: [Object], default: [] })
  formulas: { name: string; formula: string; pdfPage?: number }[];

  @Prop({ type: [String], default: [] })
  examples: string[];

  @Prop({ type: [String], default: [] })
  numericals: string[];

  @Prop({ type: [String], default: [] })
  exercises: string[];

  @Prop({ type: [String], default: [] })
  diagramsAndTables: string[];

  @Prop({ type: [String], default: [] })
  questionReferences: string[];

  @Prop({ type: [Number], default: [] })
  embedding: number[];
}

export type TextbookTopicDocument = HydratedDocument<TextbookTopic>;
export const TextbookTopicSchema = SchemaFactory.createForClass(TextbookTopic);
TextbookTopicSchema.index({ chapterId: 1, order: 1 });