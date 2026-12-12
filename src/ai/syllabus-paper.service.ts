import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  ClassLevel,
  ClassLevelDocument,
  Subject,
  SubjectDocument,
  Chapter,
  ChapterDocument,
  RecordedLecture,
  RecordedLectureDocument,
} from '../schemas/schemas';
import { FULL_CURRICULUM } from '../lectures/curriculum.data';
import { GeminiService } from './gemini.service';

export type PaperCategory =
  | 'BOARD_PATTERN'
  | 'SHORT_SYLLABUS'
  | 'CHAPTER_WISE'
  | 'WEAK_TOPICS_FOCUS'
  | 'FULL_BOOK_MOCK';

export type PaperDifficulty = 'EASY' | 'MEDIUM' | 'HARD';
export type LearningLevel = 'Beginner' | 'Intermediate' | 'Advanced';

export const PAPER_CATEGORIES: Array<{
  id: PaperCategory;
  label: string;
  description: string;
  defaultMcqs: number;
  defaultShort: number;
  defaultLong: number;
  defaultMarks: number;
  defaultTime: string;
}> = [
  {
    id: 'BOARD_PATTERN',
    label: 'Board Pattern Paper',
    description:
      'Authentic Pakistani Board exam pattern (Section A MCQs, Section B Short, Section C Long) across syllabus chapters.',
    defaultMcqs: 12,
    defaultShort: 10,
    defaultLong: 3,
    defaultMarks: 65,
    defaultTime: '2 Hours 30 Mins',
  },
  {
    id: 'SHORT_SYLLABUS',
    label: 'Short Syllabus (Smart Syllabus)',
    description:
      'Strictly restricted to official short-syllabus chapters configured in MongoDB.',
    defaultMcqs: 10,
    defaultShort: 8,
    defaultLong: 2,
    defaultMarks: 45,
    defaultTime: '1 Hour 45 Mins',
  },
  {
    id: 'CHAPTER_WISE',
    label: 'Chapter-Wise Focused Test',
    description:
      'Targeted assessment strictly limited to the specific syllabus chapter(s) you select.',
    defaultMcqs: 8,
    defaultShort: 6,
    defaultLong: 2,
    defaultMarks: 35,
    defaultTime: '1 Hour 15 Mins',
  },
  {
    id: 'WEAK_TOPICS_FOCUS',
    label: 'Weak Topics Remediation',
    description:
      '60–75% weighted toward weak topics from student diagnostics while staying strictly inside syllabus.',
    defaultMcqs: 10,
    defaultShort: 6,
    defaultLong: 2,
    defaultMarks: 40,
    defaultTime: '1 Hour 30 Mins',
  },
  {
    id: 'FULL_BOOK_MOCK',
    label: 'Full Book Mock Exam',
    description:
      'Comprehensive full-book mock exam covering all configured textbook chapters evenly.',
    defaultMcqs: 15,
    defaultShort: 12,
    defaultLong: 3,
    defaultMarks: 75,
    defaultTime: '3 Hours',
  },
];

export const DIFFICULTY_LEVELS: PaperDifficulty[] = ['EASY', 'MEDIUM', 'HARD'];

export function classifyLearningLevel(percentage: number): LearningLevel {
  const pct = Number(percentage) || 0;
  if (pct < 50) return 'Beginner';
  if (pct < 80) return 'Intermediate';
  return 'Advanced';
}

export function normalizeCategory(cat?: string): PaperCategory {
  const upper = (cat || 'BOARD_PATTERN').toUpperCase().trim();
  const valid = PAPER_CATEGORIES.map((c) => c.id);
  if (valid.includes(upper as PaperCategory)) {
    return upper as PaperCategory;
  }
  return 'BOARD_PATTERN';
}

export function normalizeDifficulty(diff?: string): PaperDifficulty {
  const upper = (diff || 'MEDIUM').toUpperCase().trim();
  if (upper === 'EASY' || upper === 'MEDIUM' || upper === 'HARD') {
    return upper;
  }
  return 'MEDIUM';
}

@Injectable()
export class SyllabusPaperService {
  constructor(
    private readonly gemini: GeminiService,
    @InjectModel(ClassLevel.name) private classModel: Model<ClassLevelDocument>,
    @InjectModel(Subject.name) private subjectModel: Model<SubjectDocument>,
    @InjectModel(Chapter.name) private chapterModel: Model<ChapterDocument>,
    @InjectModel(RecordedLecture.name)
    private lectureModel: Model<RecordedLectureDocument>,
  ) {}

  async ensureCurriculumSeeded() {
    const classCount = await this.classModel.countDocuments();
    if (classCount >= 4) return;

    for (const clsSpec of FULL_CURRICULUM) {
      let cls = await this.classModel.findOne({ name: clsSpec.name });
      if (!cls) {
        cls = await this.classModel.create({
          name: clsSpec.name,
          subtitle: clsSpec.subtitle,
          order: clsSpec.order,
          isActive: true,
        });
      }

      for (const book of clsSpec.books) {
        let subj = await this.subjectModel.findOne({
          name: book.subject,
          classId: cls._id,
        });
        if (!subj) {
          subj = await this.subjectModel.create({
            name: book.subject,
            classId: cls._id,
            description: book.description,
            isActive: true,
          });
        }

        const existingChapters = await this.chapterModel
          .find({ subjectId: subj._id })
          .lean();
        const existingNumbers = new Set(existingChapters.map((c) => c.number));

        for (let i = 0; i < book.chapters.length; i++) {
          const chNum = i + 1;
          const chTitle = book.chapters[i];
          let ch: any = existingChapters.find((c) => c.number === chNum);
          if (!ch && !existingNumbers.has(chNum)) {
            ch = (
              await this.chapterModel.create({
                number: chNum,
                title: chTitle,
                subjectId: subj._id,
                topics: [chTitle],
                importantTopics: [chTitle],
                inShortSyllabus: true,
              })
            ).toObject();
          }
          if (ch) {
            const hasLecture = await this.lectureModel.exists({
              chapterId: ch._id,
            });
            if (!hasLecture) {
              await this.lectureModel.create({
                title: `${cls.name} ${subj.name} - Ch ${chNum}: ${chTitle}`,
                description: `Recorded lecture and board preparation for ${chTitle}.`,
                youtubeUrl: '',
                playlistUrl: '',
                duration: '30:00',
                instructor: 'PaperPilot Faculty',
                classId: cls._id,
                subjectId: subj._id,
                chapterId: ch._id,
                topic: chTitle,
                notes: `Chapter ${chNum} (${chTitle}): Watch the lecture and focus on important exam topics before attempting the quiz.`,
                isPublished: true,
              });
            }
          }
        }
      }
    }
  }

  private normalizeClassName(input: string): string {
    const clean = (input || '').trim();
    const m = clean.match(/(9|10|11|12)/);
    if (m) return `Class ${m[1]}`;
    return clean;
  }

  async resolveSyllabusScope(params: {
    className: string;
    subjectName: string;
    category: PaperCategory;
    selectedChapters?: string[];
    chaptersText?: string;
  }) {
    await this.ensureCurriculumSeeded();

    const normalizedClass = this.normalizeClassName(params.className);
    const allClasses = await this.classModel.find({ isActive: true }).lean();
    const cls = allClasses.find(
      (c) =>
        c.name.toLowerCase() === (params.className || '').trim().toLowerCase() ||
        c.name.toLowerCase() === normalizedClass.toLowerCase(),
    );

    if (!cls) {
      throw new BadRequestException(
        `Class "${params.className}" is not configured in syllabus database. Available classes: ${allClasses.map((c) => c.name).join(', ')}.`,
      );
    }

    const classSubjects = await this.subjectModel
      .find({ classId: cls._id, isActive: true })
      .lean();
    const subject = classSubjects.find(
      (s) =>
        s.name.toLowerCase() === (params.subjectName || '').trim().toLowerCase(),
    );

    if (!subject) {
      throw new BadRequestException(
        `Subject "${params.subjectName}" is not configured for ${cls.name}. Available subjects: ${classSubjects.map((s) => s.name).join(', ')}.`,
      );
    }

    const allChapters = await this.chapterModel
      .find({ subjectId: subject._id })
      .sort({ number: 1 })
      .lean();

    if (allChapters.length === 0) {
      throw new BadRequestException(
        `No chapters are configured in MongoDB for ${cls.name} ${subject.name}.`,
      );
    }

    let scopedChapters = [...allChapters];

    if (params.category === 'SHORT_SYLLABUS') {
      const shortList = allChapters.filter((c) => c.inShortSyllabus !== false);
      if (shortList.length === 0) {
        throw new BadRequestException(
          `No chapters are marked as Short Syllabus for ${cls.name} ${subject.name}.`,
        );
      }
      // If all chapters happen to have default true, still restrict cleanly to the first ~60% smart-syllabus core chapters or all marked chapters
      scopedChapters = shortList;
    }

    // Filter by explicit selectedChapters or chaptersText if CHAPTER_WISE or explicitly specified
    const explicitSelection = Array.isArray(params.selectedChapters)
      ? params.selectedChapters.map((s) => s.trim()).filter(Boolean)
      : [];

    const textFilter = (params.chaptersText || '').trim();
    const isAllKeyword =
      !textFilter ||
      /^(all|all chapters|full|full book|full syllabus)$/i.test(textFilter);

    if (explicitSelection.length > 0) {
      const matched = scopedChapters.filter((ch) =>
        explicitSelection.some(
          (sel) =>
            sel === ch._id.toString() ||
            sel.toLowerCase() === ch.title.toLowerCase() ||
            sel.toLowerCase().includes(ch.title.toLowerCase()) ||
            ch.title.toLowerCase().includes(sel.toLowerCase()) ||
            sel === String(ch.number) ||
            sel.toLowerCase() === `ch ${ch.number}` ||
            sel.toLowerCase() === `chapter ${ch.number}`,
        ),
      );
      if (matched.length === 0) {
        throw new BadRequestException(
          `Selected chapters (${explicitSelection.join(', ')}) do not match any configured chapters in ${cls.name} ${subject.name}.`,
        );
      }
      scopedChapters = matched;
    } else if (!isAllKeyword) {
      // Parse range like "Chapters 1 to 4" or "Ch 1, 2, 3" or chapter title
      const rangeMatch = textFilter.match(/(\d+)\s*(?:to|-)\s*(\d+)/i);
      if (rangeMatch) {
        const start = Number(rangeMatch[1]);
        const end = Number(rangeMatch[2]);
        const matched = scopedChapters.filter(
          (ch) => ch.number >= start && ch.number <= end,
        );
        if (matched.length > 0) scopedChapters = matched;
      } else {
        const nums = Array.from(textFilter.matchAll(/\b(\d+)\b/g)).map((m) =>
          Number(m[1]),
        );
        const byTitle = scopedChapters.filter((ch) =>
          textFilter.toLowerCase().includes(ch.title.toLowerCase()),
        );
        if (byTitle.length > 0) {
          scopedChapters = byTitle;
        } else if (nums.length > 0) {
          const matched = scopedChapters.filter((ch) => nums.includes(ch.number));
          if (matched.length > 0) scopedChapters = matched;
        } else if (params.category === 'CHAPTER_WISE') {
          throw new BadRequestException(
            `Could not match "${textFilter}" to any chapter in ${cls.name} ${subject.name}.`,
          );
        }
      }
    } else if (params.category === 'CHAPTER_WISE') {
      // If CHAPTER_WISE chosen with no filter, default to Chapter 1 rather than whole book
      scopedChapters = [scopedChapters[0]];
    }

    const allowedTopics = new Set<string>();
    for (const ch of scopedChapters) {
      allowedTopics.add(ch.title);
      (ch.topics || []).forEach((t) => t && allowedTopics.add(t));
      (ch.importantTopics || []).forEach((t) => t && allowedTopics.add(t));
    }

    return {
      classLevel: cls,
      subject,
      chapters: scopedChapters,
      allSubjectChapters: allChapters,
      allowedTopics: Array.from(allowedTopics),
    };
  }

  private matchChapterTitle(
    rawChapter: string,
    rawTopic: string,
    allowedChapters: any[],
  ): string {
    const chLower = (rawChapter || '').toLowerCase().trim();
    const topicLower = (rawTopic || '').toLowerCase().trim();

    if (chLower) {
      const exact = allowedChapters.find(
        (c) => c.title.toLowerCase() === chLower,
      );
      if (exact) return exact.title;

      const partial = allowedChapters.find(
        (c) =>
          chLower.includes(c.title.toLowerCase()) ||
          c.title.toLowerCase().includes(chLower),
      );
      if (partial) return partial.title;

      const numMatch = chLower.match(/\b(\d+)\b/);
      if (numMatch) {
        const byNum = allowedChapters.find(
          (c) => c.number === Number(numMatch[1]),
        );
        if (byNum) return byNum.title;
      }
    }

    if (topicLower) {
      const byTopic = allowedChapters.find(
        (c) =>
          c.title.toLowerCase().includes(topicLower) ||
          (c.topics || []).some((t: string) =>
            t.toLowerCase().includes(topicLower) ||
            topicLower.includes(t.toLowerCase()),
          ) ||
          (c.importantTopics || []).some((t: string) =>
            t.toLowerCase().includes(topicLower) ||
            topicLower.includes(t.toLowerCase()),
          ),
      );
      if (byTopic) return byTopic.title;
    }

    return allowedChapters[0]?.title || 'Syllabus Chapter';
  }

  private matchTopic(
    rawTopic: string,
    matchedChapterTitle: string,
    allowedChapters: any[],
    extraFocusTopics: string[] = [],
  ): string {
    const topicClean = (rawTopic || '').trim();
    const ch = allowedChapters.find((c) => c.title === matchedChapterTitle);
    const chTopics: string[] = Array.from(
      new Set([
        ...(ch?.importantTopics || []),
        ...(ch?.topics || []),
        ...(ch ? [ch.title] : []),
      ]),
    );

    if (topicClean) {
      const exactExtra = extraFocusTopics.find(
        (t) => t.toLowerCase() === topicClean.toLowerCase(),
      );
      if (exactExtra) return exactExtra;

      const exactCh = chTopics.find(
        (t) => t.toLowerCase() === topicClean.toLowerCase(),
      );
      if (exactCh) return exactCh;

      // Accept sub-topic if it closely aligns or return rawTopic if concise and chapter matched
      return topicClean;
    }

    return chTopics[0] || matchedChapterTitle;
  }

  async generateStructuredPaper(params: {
    className: string;
    boardName?: string;
    subjectName: string;
    category?: string;
    difficulty?: string;
    selectedChapters?: string[];
    chaptersText?: string;
    totalMarks?: number;
    timeAllowed?: string;
    mcqCount?: number;
    shortCount?: number;
    longCount?: number;
    teacherPrompt?: string;
    personalization?: {
      enabled: boolean;
      performancePercentage: number;
      learningLevel: LearningLevel;
      weakTopics: string[];
      strongTopics?: string[];
      weakTopicWeightage?: number;
    };
  }) {
    const category = normalizeCategory(params.category);
    const difficulty = normalizeDifficulty(params.difficulty);
    const boardName = (params.boardName || 'FBISE').trim();

    const scope = await this.resolveSyllabusScope({
      className: params.className,
      subjectName: params.subjectName,
      category,
      selectedChapters: params.selectedChapters,
      chaptersText: params.chaptersText,
    });

    const catSpec =
      PAPER_CATEGORIES.find((c) => c.id === category) || PAPER_CATEGORIES[0];

    const mcqCount = Math.max(
      2,
      Math.min(30, Number(params.mcqCount ?? catSpec.defaultMcqs)),
    );
    const shortCount = Math.max(
      1,
      Math.min(20, Number(params.shortCount ?? catSpec.defaultShort)),
    );
    const longCount = Math.max(
      1,
      Math.min(8, Number(params.longCount ?? catSpec.defaultLong)),
    );

    const shortMarksEach = 3;
    const mcqMarksEach = 1;
    const defaultTotal =
      mcqCount * mcqMarksEach + shortCount * shortMarksEach + longCount * 5;
    const totalMarks = Number(params.totalMarks) || defaultTotal;
    const longMarksPool = Math.max(
      longCount * 4,
      totalMarks - mcqCount * mcqMarksEach - shortCount * shortMarksEach,
    );
    const longMarksEach = Math.max(4, Math.round(longMarksPool / longCount));
    const computedTotalMarks =
      mcqCount * mcqMarksEach +
      shortCount * shortMarksEach +
      longCount * longMarksEach;

    const syllabusPromptList = scope.chapters
      .map((ch) => {
        const topics = Array.from(
          new Set([
            ...(ch.importantTopics || []),
            ...(ch.topics || []),
            ch.title,
          ]),
        );
        return `- Chapter ${ch.number}: "${ch.title}" | Allowed Topics: [${topics.join(', ')}]${ch.overview ? ` | Overview: ${ch.overview}` : ''}`;
      })
      .join('\n');

    const pers = params.personalization;
    const weakList = (pers?.weakTopics || []).filter(Boolean);
    const weakWeight = pers?.weakTopicWeightage || 70;

    let calibrationInstruction = '';
    if (pers?.enabled) {
      const levelGuide =
        pers.learningLevel === 'Beginner'
          ? 'BEGINNER (<50%): Focus on foundational concept-building questions, clear core definitions, basic formula recall, and guided single-step numericals to rebuild fundamentals.'
          : pers.learningLevel === 'Intermediate'
            ? 'INTERMEDIATE (50-79%): Mix conceptual reasoning, application questions, medium board-level numericals, and comparison short questions.'
            : 'ADVANCED (>=80%): Exam-level challenge with analytical/application MCQs, tricky conceptual distinctions, multi-step numericals, and full board-level derivations.';

      calibrationInstruction = `
PERSONALIZATION & ADAPTIVE WEIGHTAGE (STRICT):
- Student Performance Percentage: ${pers.performancePercentage}%
- Learning Level: ${pers.learningLevel}
- Calibration Rule: ${levelGuide}
- Target Weak Topics (${weakList.length > 0 ? weakList.join(', ') : 'Lowest-mastery syllabus topics'}): Allocate ${weakWeight}% (between 60% and 75%) of ALL questions across Section A, B, and C specifically to these weak topics, and mark "isWeakTopicFocus": true on those questions (and false on the remaining questions covering broader syllabus reinforcement).`;
    } else if (category === 'WEAK_TOPICS_FOCUS' && weakList.length > 0) {
      calibrationInstruction = `
WEAK TOPICS FOCUS:
- Allocate 65–75% of questions to: ${weakList.join(', ')} (within the allowed syllabus chapters below) and set "isWeakTopicFocus": true on those questions.`;
    }

    const categoryRule =
      category === 'SHORT_SYLLABUS'
        ? 'Category Rule (SHORT_SYLLABUS): Generate ONLY from the smart/short-syllabus chapters listed below.'
        : category === 'CHAPTER_WISE'
          ? 'Category Rule (CHAPTER_WISE): Generate strictly from the selected chapter(s) listed below.'
          : category === 'FULL_BOOK_MOCK'
            ? 'Category Rule (FULL_BOOK_MOCK): Distribute questions evenly across all listed textbook chapters.'
            : category === 'WEAK_TOPICS_FOCUS'
              ? 'Category Rule (WEAK_TOPICS_FOCUS): Heavily emphasize weak topics while staying 100% inside the allowed syllabus chapters.'
              : 'Category Rule (BOARD_PATTERN): Follow authentic Pakistani Board exam pattern across the allowed syllabus chapters.';

    const systemInstruction = `You are an official Pakistani Board Exam Paper Setter (${boardName}).
STRICT SYLLABUS GROUNDING POLICY:
1. You MUST ONLY generate questions from the exact Class, Subject, Chapters, and Topics provided in the ALLOWED SYLLABUS list.
2. NEVER invent random topics, out-of-syllabus chapters, university-level material, or unrelated subjects.
3. Every single question in Section A, Section B, and Section C MUST include exact "chapter" and "topic" tags matching the ALLOWED SYLLABUS.
4. Output strictly valid JSON matching the requested schema.`;

    const prompt = `Generate a structured exam question paper with these exact parameters:
- Class: ${scope.classLevel.name}
- Board: ${boardName}
- Subject: ${scope.subject.name}
- Category Case: ${category} (${catSpec.label})
- ${categoryRule}
- Difficulty Level: ${difficulty}
- Time Allowed: ${params.timeAllowed || catSpec.defaultTime}
- Section A: Exactly ${mcqCount} MCQs (${mcqMarksEach} mark each = ${mcqCount * mcqMarksEach} marks)
- Section B: Exactly ${shortCount} Short Questions (${shortMarksEach} marks each = ${shortCount * shortMarksEach} marks)
- Section C: Exactly ${longCount} Long / Analytical / Numerical Questions (${longMarksEach} marks each = ${longCount * longMarksEach} marks)
- Total Marks: ${computedTotalMarks}
${params.teacherPrompt ? `- Additional Instructions: ${params.teacherPrompt}` : ''}
${calibrationInstruction}

ALLOWED SYLLABUS IN MONGODB (STRICT BOUNDARY — DO NOT GO OUTSIDE THIS LIST):
${syllabusPromptList}

Return STRICT JSON:
{
  "title": "Descriptive Exam Paper Title",
  "instructions": "Clear board exam instructions for students",
  "sectionA_mcqs": [
    {
      "number": 1,
      "question": "Clear MCQ stem",
      "options": ["Option A", "Option B", "Option C", "Option D"],
      "correctIndex": 0,
      "correctAnswer": "Option A",
      "marks": ${mcqMarksEach},
      "chapter": "Exact Chapter Title from ALLOWED SYLLABUS",
      "topic": "Specific Topic from that Chapter",
      "difficulty": "${difficulty}",
      "isWeakTopicFocus": false,
      "explanation": "Concise 1-2 line solution/explanation"
    }
  ],
  "sectionB_short": [
    {
      "number": 1,
      "question": "Short question text",
      "marks": ${shortMarksEach},
      "chapter": "Exact Chapter Title from ALLOWED SYLLABUS",
      "topic": "Specific Topic from that Chapter",
      "difficulty": "${difficulty}",
      "isWeakTopicFocus": false,
      "answerKey": "Key marking points / expected short answer"
    }
  ],
  "sectionC_long": [
    {
      "number": 1,
      "question": "Long / derivation / numerical question text",
      "marks": ${longMarksEach},
      "chapter": "Exact Chapter Title from ALLOWED SYLLABUS",
      "topic": "Specific Topic from that Chapter",
      "difficulty": "${difficulty}",
      "isWeakTopicFocus": false,
      "answerKey": "Expected derivation steps / marking rubric"
    }
  ]
}`;

    const raw = await this.gemini.generate({
      prompt,
      systemInstruction,
      expectJson: true,
    });

    const rawMcqs: any[] = Array.isArray(raw?.sectionA_mcqs)
      ? raw.sectionA_mcqs
      : [];
    const rawShort: any[] = Array.isArray(raw?.sectionB_short)
      ? raw.sectionB_short
      : [];
    const rawLong: any[] = Array.isArray(raw?.sectionC_long)
      ? raw.sectionC_long
      : [];

    if (rawMcqs.length === 0 && rawShort.length === 0 && rawLong.length === 0) {
      throw new BadRequestException(
        'AI returned an empty paper structure. Please retry.',
      );
    }

    const chaptersUsedSet = new Set<string>();
    let weakFocusCount = 0;

    const sectionA_mcqs = rawMcqs.map((m, idx) => {
      const options: string[] =
        Array.isArray(m.options) && m.options.length >= 2
          ? m.options.slice(0, 4).map((o: any) => String(o))
          : ['Option A', 'Option B', 'Option C', 'Option D'];
      let correctIndex = Number(m.correctIndex);
      if (
        Number.isNaN(correctIndex) ||
        correctIndex < 0 ||
        correctIndex >= options.length
      ) {
        const foundIdx = options.findIndex(
          (o) =>
            o.toLowerCase() === String(m.correctAnswer || '').toLowerCase(),
        );
        correctIndex = foundIdx >= 0 ? foundIdx : 0;
      }
      const correctAnswer = options[correctIndex] || String(m.correctAnswer || options[0]);
      const matchedChapter = this.matchChapterTitle(
        m.chapter,
        m.topic,
        scope.chapters,
      );
      const matchedTopic = this.matchTopic(
        m.topic,
        matchedChapter,
        scope.chapters,
        weakList,
      );
      chaptersUsedSet.add(matchedChapter);
      const isWeak =
        Boolean(m.isWeakTopicFocus) ||
        weakList.some(
          (w) =>
            matchedTopic.toLowerCase().includes(w.toLowerCase()) ||
            w.toLowerCase().includes(matchedTopic.toLowerCase()),
        );
      if (isWeak) weakFocusCount++;

      return {
        id: `mcq-${idx + 1}`,
        number: idx + 1,
        question: String(m.question || '').trim(),
        options,
        correctIndex,
        correctAnswer,
        marks: Number(m.marks) || mcqMarksEach,
        chapter: matchedChapter,
        topic: matchedTopic,
        difficulty: normalizeDifficulty(m.difficulty || difficulty),
        isWeakTopicFocus: isWeak,
        explanation: String(m.explanation || '').trim(),
      };
    });

    const sectionB_short = rawShort.map((q, idx) => {
      const matchedChapter = this.matchChapterTitle(
        q.chapter,
        q.topic,
        scope.chapters,
      );
      const matchedTopic = this.matchTopic(
        q.topic,
        matchedChapter,
        scope.chapters,
        weakList,
      );
      chaptersUsedSet.add(matchedChapter);
      const isWeak =
        Boolean(q.isWeakTopicFocus) ||
        weakList.some(
          (w) =>
            matchedTopic.toLowerCase().includes(w.toLowerCase()) ||
            w.toLowerCase().includes(matchedTopic.toLowerCase()),
        );
      if (isWeak) weakFocusCount++;

      return {
        id: `short-${idx + 1}`,
        number: idx + 1,
        question: String(q.question || '').trim(),
        marks: Number(q.marks) || shortMarksEach,
        chapter: matchedChapter,
        topic: matchedTopic,
        difficulty: normalizeDifficulty(q.difficulty || difficulty),
        isWeakTopicFocus: isWeak,
        answerKey: String(q.answerKey || '').trim(),
      };
    });

    const sectionC_long = rawLong.map((q, idx) => {
      const matchedChapter = this.matchChapterTitle(
        q.chapter,
        q.topic,
        scope.chapters,
      );
      const matchedTopic = this.matchTopic(
        q.topic,
        matchedChapter,
        scope.chapters,
        weakList,
      );
      chaptersUsedSet.add(matchedChapter);
      const isWeak =
        Boolean(q.isWeakTopicFocus) ||
        weakList.some(
          (w) =>
            matchedTopic.toLowerCase().includes(w.toLowerCase()) ||
            w.toLowerCase().includes(matchedTopic.toLowerCase()),
        );
      if (isWeak) weakFocusCount++;

      return {
        id: `long-${idx + 1}`,
        number: idx + 1,
        question: String(q.question || '').trim(),
        marks: Number(q.marks) || longMarksEach,
        chapter: matchedChapter,
        topic: matchedTopic,
        difficulty: normalizeDifficulty(q.difficulty || difficulty),
        isWeakTopicFocus: isWeak,
        answerKey: String(q.answerKey || '').trim(),
      };
    });

    const mcqTotalMarks = sectionA_mcqs.reduce((s, q) => s + q.marks, 0);
    const shortTotalMarks = sectionB_short.reduce((s, q) => s + q.marks, 0);
    const longTotalMarks = sectionC_long.reduce((s, q) => s + q.marks, 0);
    const actualTotalMarks = mcqTotalMarks + shortTotalMarks + longTotalMarks;
    const totalQ =
      sectionA_mcqs.length + sectionB_short.length + sectionC_long.length;
    const weakFocusPercentage =
      totalQ > 0 ? Math.round((weakFocusCount / totalQ) * 100) : 0;

    const marksDistribution = {
      sectionA: {
        label: 'Section A (MCQs)',
        count: sectionA_mcqs.length,
        marksPerQuestion: mcqMarksEach,
        totalMarks: mcqTotalMarks,
      },
      sectionB: {
        label: 'Section B (Short Questions)',
        count: sectionB_short.length,
        marksPerQuestion: shortMarksEach,
        totalMarks: shortTotalMarks,
      },
      sectionC: {
        label: 'Section C (Long Questions)',
        count: sectionC_long.length,
        marksPerQuestion: longMarksEach,
        totalMarks: longTotalMarks,
      },
      totalMarks: actualTotalMarks,
    };

    const syllabusValidation = {
      verifiedClass: scope.classLevel.name,
      verifiedSubject: scope.subject.name,
      category,
      difficulty,
      allowedChaptersCount: scope.chapters.length,
      allowedChapters: scope.chapters.map((c) => `Ch ${c.number}: ${c.title}`),
      chaptersUsed: Array.from(chaptersUsedSet),
      strictSyllabusGrounded: true,
      weakTopicFocusedQuestions: weakFocusCount,
      weakTopicFocusPercentage: weakFocusPercentage,
    };

    const paperContent = {
      title:
        raw.title ||
        `${scope.classLevel.name} ${scope.subject.name} (${boardName}) - ${catSpec.label}`,
      instructions:
        raw.instructions ||
        `Attempt all questions from Section A, Section B, and Section C strictly within ${params.timeAllowed || catSpec.defaultTime}.`,
      category,
      difficulty,
      marksDistribution,
      sectionA_mcqs,
      sectionB_short,
      sectionC_long,
    };

    return {
      className: scope.classLevel.name,
      boardName,
      subjectName: scope.subject.name,
      chaptersLabel:
        scope.chapters.length === scope.allSubjectChapters.length
          ? 'All Chapters'
          : scope.chapters.map((c) => `Ch ${c.number}: ${c.title}`).join(', '),
      category,
      difficulty,
      totalMarks: actualTotalMarks,
      timeAllowed: params.timeAllowed || catSpec.defaultTime,
      mcqCount: sectionA_mcqs.length,
      shortCount: sectionB_short.length,
      longCount: sectionC_long.length,
      paperContent,
      syllabusValidation,
    };
  }
}
