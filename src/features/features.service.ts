import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { Model, Types } from 'mongoose';
import { v2 as cloudinary } from 'cloudinary';
import {
  ClassLevel,
  ClassLevelDocument,
  Subject,
  SubjectDocument,
  Book,
  BookDocument,
  Chapter,
  ChapterDocument,
  RecordedLecture,
  RecordedLectureDocument,
  LectureProgress,
  LectureProgressDocument,
  PastPaper,
  PastPaperDocument,
  PaperAnalysis,
  PaperAnalysisDocument,
  AiChatMessage,
  AiChatMessageDocument,
  QuizAttempt,
  QuizAttemptDocument,
  WeaknessReport,
  WeaknessReportDocument,
  UploadedFile,
  UploadedFileDocument,
  GeneratedPaper,
  GeneratedPaperDocument,
  StudentProfile,
  StudentProfileDocument,
} from '../schemas/schemas';
import { GeminiService } from '../ai/gemini.service';
import {
  SyllabusPaperService,
  PAPER_CATEGORIES,
  DIFFICULTY_LEVELS,
  classifyLearningLevel,
  normalizeCategory,
  normalizeDifficulty,
} from '../ai/syllabus-paper.service';
import { AdaptiveService } from '../adaptive/adaptive.service';

@Injectable()
export class FeaturesService {
  constructor(
    private config: ConfigService,
    private gemini: GeminiService,
    private syllabusPaper: SyllabusPaperService,
    private adaptiveService: AdaptiveService,
    @InjectModel(ClassLevel.name) private classModel: Model<ClassLevelDocument>,
    @InjectModel(Subject.name) private subjectModel: Model<SubjectDocument>,
    @InjectModel(Book.name) private bookModel: Model<BookDocument>,
    @InjectModel(Chapter.name) private chapterModel: Model<ChapterDocument>,
    @InjectModel(RecordedLecture.name)
    private lectureModel: Model<RecordedLectureDocument>,
    @InjectModel(LectureProgress.name)
    private progressModel: Model<LectureProgressDocument>,
    @InjectModel(PastPaper.name) private paperModel: Model<PastPaperDocument>,
    @InjectModel(PaperAnalysis.name)
    private analysisModel: Model<PaperAnalysisDocument>,
    @InjectModel(AiChatMessage.name)
    private chatModel: Model<AiChatMessageDocument>,
    @InjectModel(QuizAttempt.name) private quizModel: Model<QuizAttemptDocument>,
    @InjectModel(WeaknessReport.name)
    private weaknessModel: Model<WeaknessReportDocument>,
    @InjectModel(UploadedFile.name)
    private fileModel: Model<UploadedFileDocument>,
    @InjectModel(GeneratedPaper.name)
    private genPaperModel: Model<GeneratedPaperDocument>,
    @InjectModel(StudentProfile.name)
    private profileModel: Model<StudentProfileDocument>,
  ) {
    cloudinary.config({
      cloud_name: this.config.get<string>('CLOUDINARY_CLOUD_NAME'),
      api_key: this.config.get<string>('CLOUDINARY_API_KEY'),
      api_secret: this.config.get<string>('CLOUDINARY_API_SECRET'),
    });
  }

  private detectClassFromText(text: string, fallback: string): string {
    const lower = String(text || '').toLowerCase();
    if (/\b(class\s*12|12th|2nd\s*year|second\s*year|hssc\s*2|hssc\s*ii)\b/.test(lower)) {
      return 'Class 12';
    }
    if (/\b(class\s*11|11th|1st\s*year|first\s*year|hssc\s*1|hssc\s*i)\b/.test(lower)) {
      return 'Class 11';
    }
    if (/\b(class\s*10|10th|matric\s*2|ssc\s*2|ssc\s*ii)\b/.test(lower)) {
      return 'Class 10';
    }
    if (/\b(class\s*9|9th|matric\s*1|ssc\s*1|ssc\s*i)\b/.test(lower)) {
      return 'Class 9';
    }
    const m = String(fallback || '').match(/(9|10|11|12)/);
    return m ? `Class ${m[1]}` : fallback || 'Class 9';
  }

  private detectSubjectFromText(
    text: string,
    availableSubjects: any[],
    fallback: string,
  ): string {
    const lower = String(text || '').toLowerCase();
    for (const s of availableSubjects) {
      const name = String(s.name || '').trim();
      const sLower = name.toLowerCase();
      if (lower.includes(sLower)) return name;
      if (sLower === 'mathematics' && /\b(math|maths)\b/.test(lower)) return name;
      if (sLower === 'computer science' && /\b(computer|cs)\b/.test(lower)) return name;
      if (sLower === 'pakistan studies' && /\b(pak\s*studies|pak\s*study|pst)\b/.test(lower)) {
        return name;
      }
      if (sLower === 'physics' && /\bphy\b/.test(lower)) return name;
      if (sLower === 'chemistry' && /\bchem\b/.test(lower)) return name;
      if (sLower === 'biology' && /\bbio\b/.test(lower)) return name;
    }
    return fallback || availableSubjects[0]?.name || 'Physics';
  }

  // 1. AI STUDY ASSISTANT (Live Gemini AI + Exact MongoDB Class 9-12 Curriculum & Book Grounding)
  async getChatSessions(userId: string) {
    const msgs = await this.chatModel
      .find({ userId })
      .sort({ createdAt: 1 })
      .lean();

    const sessionMap = new Map<string, any>();
    for (const m of msgs) {
      if (!sessionMap.has(m.sessionId)) {
        sessionMap.set(m.sessionId, {
          id: m.sessionId,
          title: m.sessionTitle,
          className: m.className,
          subject: m.subject,
          chapter: m.chapter,
          topic: m.topic,
          messages: [],
        });
      }
      sessionMap.get(m.sessionId).messages.push({
        id: m._id.toString(),
        role: m.role,
        content: m.content,
        time: new Date((m as any).createdAt).toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        }),
      });
    }

    return Array.from(sessionMap.values()).reverse();
  }

  async sendChatMessage(
    userId: string,
    body: {
      sessionId: string;
      sessionTitle?: string;
      className: string;
      subject: string;
      chapter?: string;
      topic?: string;
      message: string;
    },
  ) {
    const query = (body.message || '').trim();
    if (!query) throw new BadRequestException('Message cannot be empty.');

    await this.syllabusPaper.ensureCurriculumSeeded();

    const sessionId = body.sessionId || `session-${Date.now()}`;
    const resolvedClassName = this.detectClassFromText(
      query,
      body.className || 'Class 9',
    );

    const allClasses = await this.classModel.find({ isActive: true }).lean();
    const classDoc =
      allClasses.find(
        (c: any) => c.name.toLowerCase() === resolvedClassName.toLowerCase(),
      ) || allClasses[0];

    const classSubjects = classDoc
      ? await this.subjectModel
          .find({ classId: classDoc._id, isActive: true })
          .sort({ name: 1 })
          .lean()
      : [];

    const resolvedSubjectName = this.detectSubjectFromText(
      query,
      classSubjects,
      body.subject || 'Physics',
    );

    const subjectDoc =
      classSubjects.find(
        (s: any) => s.name.toLowerCase() === resolvedSubjectName.toLowerCase(),
      ) || classSubjects[0];

    const [subjectChapters, subjectBook] = subjectDoc
      ? await Promise.all([
          this.chapterModel
            .find({ subjectId: subjectDoc._id })
            .sort({ number: 1 })
            .lean(),
          this.bookModel
            .findOne({ subjectId: subjectDoc._id })
            .sort({ createdAt: -1 })
            .lean(),
        ])
      : [[], null];

    // Match selected chapter OR a chapter number/title mentioned directly inside the student's question
    const requestedChapterRaw = String(body.chapter || '').trim();
    const chNumInQuery = query.match(/\b(?:chapter|ch|unit)\s*[-:.#]?\s*(\d{1,2})\b/i);
    let activeChapterDoc: any = null;

    if (chNumInQuery) {
      activeChapterDoc =
        subjectChapters.find((c: any) => c.number === Number(chNumInQuery[1])) ||
        null;
    }
    if (!activeChapterDoc && requestedChapterRaw && requestedChapterRaw !== 'All Chapters') {
      activeChapterDoc =
        subjectChapters.find(
          (c: any) =>
            c.title.toLowerCase() === requestedChapterRaw.toLowerCase() ||
            requestedChapterRaw.toLowerCase().includes(c.title.toLowerCase()) ||
            c.title.toLowerCase().includes(requestedChapterRaw.toLowerCase()),
        ) || null;
    }

    const chapterForStorage =
      activeChapterDoc?.title ||
      (requestedChapterRaw && requestedChapterRaw !== 'All Chapters'
        ? requestedChapterRaw
        : 'All Chapters');

    const sessionTitle =
      body.sessionTitle || `${resolvedClassName} ${resolvedSubjectName}`;

    await this.chatModel.create({
      userId,
      sessionId,
      sessionTitle,
      className: resolvedClassName,
      subject: resolvedSubjectName,
      chapter: chapterForStorage,
      topic: body.topic || '',
      role: 'user',
      content: query,
    });

    const history = await this.chatModel
      .find({ userId, sessionId })
      .sort({ createdAt: -1 })
      .limit(8)
      .lean();

    const historyText = history
      .reverse()
      .map((h) => `${h.role === 'user' ? 'Student' : 'Assistant'}: ${h.content}`)
      .join('\n');

    // Build VERIFIED MongoDB Class 9-12 Curriculum & Book Context
    const exactChaptersList =
      subjectChapters.length > 0
        ? subjectChapters
            .map((c: any) => `Chapter ${c.number}: ${c.title}`)
            .join('\n')
        : 'No chapters found in database for this subject.';

    const subjectsListText =
      classSubjects.length > 0
        ? classSubjects.map((s: any) => s.name).join(', ')
        : resolvedSubjectName;

    let selectedChapterContent = '';
    if (activeChapterDoc) {
      const chTopics = Array.from(
        new Set([
          ...(activeChapterDoc.importantTopics || []),
          ...(activeChapterDoc.topics || []),
        ]),
      );
      selectedChapterContent += `Selected Chapter: Chapter ${activeChapterDoc.number}: ${activeChapterDoc.title}\n`;
      if (activeChapterDoc.overview) {
        selectedChapterContent += `Chapter Overview: ${activeChapterDoc.overview}\n`;
      }
      if (chTopics.length > 0) {
        selectedChapterContent += `Chapter Topics: ${chTopics.join(', ')}\n`;
      }
      if (activeChapterDoc.aiAnalysis?.definitions?.length > 0) {
        const defs = activeChapterDoc.aiAnalysis.definitions
          .slice(0, 12)
          .map((d: any) => `${d.term}: ${d.definition}`)
          .join('\n');
        selectedChapterContent += `Key Definitions:\n${defs}\n`;
      }
      if (activeChapterDoc.rawText && activeChapterDoc.rawText.trim().length > 50) {
        selectedChapterContent += `\n--- ACTUAL UPLOADED TEXTBOOK CHAPTER CONTENT ---\n${activeChapterDoc.rawText.trim().slice(0, 12000)}\n--- END OF CHAPTER CONTENT ---\n`;
      }
    }

    const systemInstruction = `You are PaperPilot AI Study Assistant, an expert Pakistani Board (Class 9, Class 10, Class 11, Class 12) personal tutor.

CRITICAL ACCURACY & RESPONSE RULES (FOLLOW 100%):
1. EXACT STUDENT INTENT & FORMAT: Answer EXACTLY in the style, length, and format the student asks for.
   - If the student asks in Roman Urdu -> reply in clear, natural Roman Urdu (keep scientific terms/formulas accurate).
   - If the student asks in Urdu script -> reply in Urdu script.
   - If the student asks in English -> reply in English.
   - If they ask a short question or definition -> give a direct, concise, exam-accurate answer (do NOT add long essays unless asked).
   - If they ask for a long question / derivation / explanation -> provide structured headings, clear steps, and formulas.
   - If they ask to solve a numerical -> strictly show: Given Data -> Required -> Formula -> Step-by-Step Calculation -> Final Answer with Unit.
   - If they ask for MCQs, differences/table, summary, or translation -> output in that exact requested format.
2. EXACT CURRICULUM CHAPTER NAMES (NO HALLUCINATION):
   - Whenever the student asks about chapter names, chapter numbers, syllabus, or topics of ${resolvedClassName} ${resolvedSubjectName}, use ONLY the VERIFIED CHAPTER LIST FROM DATABASE below. NEVER invent, rename, or mix chapters from other classes or Indian/NCERT textbooks!
3. TEXTBOOK GROUNDING:
   - When textbook content is provided below for the selected chapter, base your answer directly on it.

VERIFIED DATABASE CURRICULUM CONTEXT:
- Class: ${resolvedClassName}
- Available Subjects in ${resolvedClassName}: ${subjectsListText}
- Selected Subject: ${resolvedSubjectName}
- Book Title: ${subjectBook?.title || `${resolvedClassName} ${resolvedSubjectName} Textbook`}
- Focus Topic: ${body.topic || 'None specified'}

EXACT VERIFIED CHAPTERS OF ${resolvedClassName.toUpperCase()} ${resolvedSubjectName.toUpperCase()} (FROM MONGODB):
${exactChaptersList}

${selectedChapterContent}`;

    const aiReply = await this.gemini.generate({
      prompt: `Conversation so far:\n${historyText}\n\nNow answer the student's latest message directly, accurately, and in the exact language and style they asked for.`,
      systemInstruction,
    });

    const savedReply = await this.chatModel.create({
      userId,
      sessionId,
      sessionTitle,
      className: resolvedClassName,
      subject: resolvedSubjectName,
      chapter: chapterForStorage,
      topic: body.topic || '',
      role: 'assistant',
      content: aiReply,
    });

    return {
      sessionId,
      reply: {
        id: savedReply._id.toString(),
        role: 'assistant',
        content: aiReply,
        time: new Date().toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        }),
      },
    };
  }

  async deleteChatSession(userId: string, sessionId: string) {
    await this.chatModel.deleteMany({ userId, sessionId });
    return { ok: true };
  }

  // 2. AI QUIZ GENERATOR (Strictly Grounded in MongoDB Syllabus + Skill Categories)
  async generateQuiz(body: {
    className: string;
    board: string;
    subject: string;
    chapter?: string;
    topic?: string;
    difficulty: string;
    questionCount: number;
    questionType?: string;
  }) {
    const count = Math.min(15, Math.max(3, Number(body.questionCount) || 5));
    const difficulty = normalizeDifficulty(body.difficulty);
    const isAllChapters =
      !body.chapter || body.chapter === 'All Chapters';

    const scope = await this.syllabusPaper.resolveSyllabusScope({
      className: body.className || 'Class 9',
      subjectName: body.subject || 'Physics',
      category: isAllChapters ? 'BOARD_PATTERN' : 'CHAPTER_WISE',
      chaptersText: body.chapter,
    });

    const syllabusBlock = scope.chapters
      .map((ch) => {
        const topics = Array.from(
          new Set([
            ...(ch.importantTopics || []),
            ...(ch.topics || []),
            ch.title,
          ]),
        );
        const excerpt = ch.rawText
          ? ` | Textbook Excerpt: ${ch.rawText.slice(0, 1200)}`
          : '';
        return `- Ch ${ch.number}: "${ch.title}" | Topics: [${topics.join(', ')}]${excerpt}`;
      })
      .join('\n');

    const systemInstruction = `You are a Pakistani Board Exam Quiz Generator (${body.board || 'FBISE'}).
STRICT SYLLABUS GROUNDING: Only generate questions from the exact Class, Subject, Chapters, and Topics listed below. Never invent random or out-of-syllabus topics.`;

    const prompt = `Generate ${count} exam-style multiple-choice questions strictly grounded in this syllabus:
Class: ${scope.classLevel.name}
Board: ${body.board || 'FBISE'}
Subject: ${scope.subject.name}
Topic Focus: ${body.topic || 'Core Syllabus Topics'}
Difficulty: ${difficulty}
Style: ${body.questionType || 'MCQs'}

ALLOWED SYLLABUS CHAPTERS & TOPICS:
${syllabusBlock}

Return STRICT JSON:
{
  "questions": [
    {
      "id": "q1",
      "question": "Question text here",
      "options": ["Option A", "Option B", "Option C", "Option D"],
      "correctIndex": 0,
      "chapter": "Exact Chapter Title from ALLOWED SYLLABUS",
      "topic": "Specific Topic Name from that Chapter",
      "skillCategory": "One of: Definitions | Basic Concepts | Formulas | Numerical Problems | Conceptual Application",
      "difficulty": "${difficulty}",
      "pastPaperRef": "Board Trend (e.g. FBISE Pattern)",
      "explanation": "Clear 1-2 line explanation of the correct answer"
    }
  ]
}`;

    const data = await this.gemini.generate({
      prompt,
      systemInstruction,
      expectJson: true,
    });
    const rawQuestions = Array.isArray(data?.questions) ? data.questions : [];
    if (rawQuestions.length === 0) {
      throw new BadRequestException('Could not generate quiz. Please try again.');
    }

    const questions = rawQuestions.map((q: any, idx: number) => {
      const options =
        Array.isArray(q.options) && q.options.length >= 2
          ? q.options.slice(0, 4).map((o: any) => String(o))
          : ['Option A', 'Option B', 'Option C', 'Option D'];
      const correctIndex = Math.max(
        0,
        Math.min(options.length - 1, Number(q.correctIndex) || 0),
      );
      const matchedCh =
        scope.chapters.find(
          (c) =>
            c.title.toLowerCase() === String(q.chapter || '').toLowerCase() ||
            String(q.chapter || '')
              .toLowerCase()
              .includes(c.title.toLowerCase()),
        )?.title ||
        scope.chapters[0]?.title ||
        body.chapter ||
        'General';

      const qText = String(q.question || '').trim();
      const skillCategory = this.adaptiveService.normalizeSkillCategory(
        q.skillCategory,
        qText,
      );

      return {
        id: q.id || `q${idx + 1}`,
        question: qText,
        options,
        correctIndex,
        chapter: matchedCh,
        topic: String(q.topic || body.topic || matchedCh).trim(),
        skillCategory,
        difficulty: normalizeDifficulty(q.difficulty || difficulty),
        pastPaperRef: q.pastPaperRef || `${body.board || 'FBISE'} Pattern`,
        explanation: String(q.explanation || '').trim(),
      };
    });

    return { questions };
  }

  async submitQuiz(userId: string, body: any) {
    const questions: any[] = Array.isArray(body.questions) ? body.questions : [];
    const answers: Record<string, number> = body.answers || {};

    if (questions.length === 0) {
      throw new BadRequestException('No quiz questions submitted.');
    }

    const subjectName = body.subject || 'Physics';
    const className = body.className || 'Class 9';

    let correctCount = 0;
    const chapterStats = new Map<string, { correct: number; total: number }>();
    const topicStats = new Map<
      string,
      { chapter: string; topic: string; correct: number; total: number }
    >();

    const evaluatedQuestions = questions.map((q, idx) => {
      const key = q.id || `q${idx + 1}`;
      const selected =
        answers[key] !== undefined && answers[key] !== null
          ? Number(answers[key])
          : null;
      const isCorrect = selected === Number(q.correctIndex);
      if (isCorrect) correctCount++;

      const chapterName =
        q.chapter ||
        (body.chapter && body.chapter !== 'All Chapters'
          ? body.chapter
          : 'General');
      const topicName = (q.topic || body.topic || chapterName || subjectName).trim();
      const skillCategory = this.adaptiveService.normalizeSkillCategory(
        q.skillCategory,
        q.question,
      );

      const cStat = chapterStats.get(chapterName) || { correct: 0, total: 0 };
      cStat.total += 1;
      if (isCorrect) cStat.correct += 1;
      chapterStats.set(chapterName, cStat);

      const tKey = topicName.toLowerCase();
      const tStat = topicStats.get(tKey) || {
        chapter: chapterName,
        topic: topicName,
        correct: 0,
        total: 0,
      };
      tStat.total += 1;
      if (isCorrect) tStat.correct += 1;
      topicStats.set(tKey, tStat);

      return {
        ...q,
        chapter: chapterName,
        topic: topicName,
        skillCategory,
        userSelectedIndex: selected,
        isCorrect,
      };
    });

    const totalQuestions = questions.length;
    const totalMarks = totalQuestions * 2;
    const score = correctCount * 2;
    const percentage = Math.round((correctCount / totalQuestions) * 100);
    const learningLevel = classifyLearningLevel(percentage);

    const chapterBreakdown = Array.from(chapterStats.entries()).map(
      ([chapter, stat]) => ({
        chapter,
        total: stat.total,
        correct: stat.correct,
        accuracy: Math.round((stat.correct / stat.total) * 100),
      }),
    );

    const topicBreakdown = Array.from(topicStats.values()).map((stat) => {
      const accuracy = Math.round((stat.correct / stat.total) * 100);
      const status =
        accuracy < 50 ? 'Weak' : accuracy < 80 ? 'Moderate' : 'Strong';
      return {
        topic: stat.topic,
        chapter: stat.chapter,
        total: stat.total,
        correct: stat.correct,
        wrong: stat.total - stat.correct,
        accuracy,
        status,
      };
    });

    const strongTopics = topicBreakdown
      .filter((t) => t.accuracy >= 80)
      .map((t) => t.topic);
    const weakTopics = topicBreakdown
      .filter((t) => t.accuracy < 80)
      .sort((a, b) => a.accuracy - b.accuracy)
      .map((t) => t.topic);

    const attempt = await this.quizModel.create({
      userId,
      className,
      board: body.board || 'FBISE',
      subject: subjectName,
      chapter: body.chapter || 'All Chapters',
      topic: body.topic || '',
      difficulty: body.difficulty || 'Medium',
      questionType: body.questionType || 'MCQs',
      questions: evaluatedQuestions,
      totalQuestions,
      correctCount,
      score,
      totalMarks,
      percentage,
      timeTakenSeconds: Number(body.timeTakenSeconds) || 0,
      learningLevel,
      chapterBreakdown,
      topicBreakdown,
      strongTopics,
      weakTopics,
      sourceType: body.sourceType || (body.isAdaptive ? 'ADAPTIVE_QUIZ' : 'AI_QUIZ'),
      paperId:
        body.paperId && Types.ObjectId.isValid(body.paperId)
          ? new Types.ObjectId(body.paperId)
          : null,
      isAdaptive: Boolean(body.isAdaptive),
      adaptiveMode: body.adaptiveMode || (body.isAdaptive ? 'ADAPTIVE' : 'STANDARD'),
    });

    for (const stat of topicStats.values()) {
      const existing = await this.weaknessModel.findOne({
        userId,
        subject: subjectName,
        topic: stat.topic,
      });

      const prevAttempted = existing?.questionsAttempted || 0;
      const prevCorrect = existing?.correctCount || 0;
      const prevWrong = existing?.wrongCount || 0;

      const questionsAttempted = prevAttempted + stat.total;
      const cumulativeCorrect = prevCorrect + stat.correct;
      const cumulativeWrong = prevWrong + (stat.total - stat.correct);
      const accuracy = Math.round(
        (cumulativeCorrect / Math.max(1, questionsAttempted)) * 100,
      );
      const status =
        accuracy < 50 ? 'Weak' : accuracy < 80 ? 'Moderate' : 'Strong';
      const priorityScore = (100 - accuracy) + cumulativeWrong * 8;

      await this.weaknessModel.findOneAndUpdate(
        { userId, subject: subjectName, topic: stat.topic },
        {
          userId,
          className,
          subject: subjectName,
          chapter: stat.chapter || body.chapter || 'General',
          topic: stat.topic,
          accuracy,
          questionsAttempted,
          correctCount: cumulativeCorrect,
          wrongCount: cumulativeWrong,
          status,
          priorityScore,
          lastTestedAt: new Date(),
          pattern:
            accuracy < 50
              ? 'Conceptual Gap'
              : accuracy < 80
                ? 'Needs Practice'
                : 'Strong Topic',
          recommendation:
            accuracy < 50
              ? `High-priority weak area (${accuracy}% accuracy across ${questionsAttempted} questions). Re-watch the ${stat.chapter} recorded lecture, review core definitions with AI Assistant, and take an Adaptive Quiz.`
              : accuracy < 80
                ? `Developing area (${accuracy}% accuracy). Solve targeted Adaptive Quiz questions on ${stat.topic} to cross the 80% mastery threshold.`
                : `Strong mastery (${accuracy}% accuracy). Maintain retention with occasional Advanced board-pattern mock papers.`,
        },
        { new: true, upsert: true },
      );
    }

    let adaptive: any = null;
    try {
      adaptive = await this.adaptiveService.recordAttemptAndUpdateProfile(
        userId,
        attempt,
      );
    } catch {
      adaptive = null;
    }

    return {
      attempt: adaptive?.updatedAttempt || attempt,
      analytics: {
        percentage,
        learningLevel,
        strongTopics,
        weakTopics,
        chapterBreakdown,
        topicBreakdown,
        skillBreakdown: adaptive?.skillBreakdown || [],
      },
      adaptive,
    };
  }

  async getQuizHistory(userId: string) {
    return this.quizModel.find({ userId }).sort({ createdAt: -1 }).limit(20).lean();
  }

  // 3. PAST PAPER LIBRARY + COMBINED 3-YEAR AI ANALYSIS
  async getPublicPastPapers(filters: {
    className?: string;
    subject?: string;
    year?: string;
    examType?: string;
  }) {
    const papers = await this.paperModel
      .find()
      .populate('classId', 'name')
      .populate('boardId', 'name shortName')
      .populate('subjectId', 'name')
      .sort({ examYear: -1, createdAt: -1 })
      .lean();

    return papers.filter((p: any) => {
      const okClass =
        !filters.className ||
        filters.className === 'All' ||
        p.classId?.name === filters.className;
      const okSubj =
        !filters.subject ||
        filters.subject === 'All' ||
        p.subjectId?.name === filters.subject;
      const okYear =
        !filters.year ||
        filters.year === 'All' ||
        String(p.examYear) === filters.year;
      const okType =
        !filters.examType ||
        filters.examType === 'All' ||
        p.examType === filters.examType;
      return okClass && okSubj && okYear && okType;
    });
  }

  async getCombinedPastPaperAnalysis(className: string, subjectName: string) {
    const papers = await this.paperModel
      .find()
      .populate('classId', 'name')
      .populate('boardId', 'shortName')
      .populate('subjectId', 'name')
      .sort({ examYear: -1 })
      .lean();

    const matched = papers.filter(
      (p: any) =>
        (!className || className === 'All' || p.classId?.name === className) &&
        (!subjectName ||
          subjectName === 'All' ||
          p.subjectId?.name === subjectName),
    );

    const existingSummaries = matched
      .filter((p: any) => p.aiAnalysis)
      .map(
        (p: any) =>
          `Year ${p.examYear} (${p.boardId?.shortName}): ${p.aiAnalysis.summary} | Topics: ${(p.aiAnalysis.importantTopics || []).map((t: any) => t.topic).join(', ')}`,
      )
      .join('\n');

    const prompt = `Analyze the previous 3 years of Pakistani Board past papers for ${className} ${subjectName}.
Uploaded Paper Summaries:\n${existingSummaries || 'Provide authentic Pakistani Board 3-year past paper pattern analysis for this class and subject.'}

Return STRICT JSON:
{
  "summary": "Overall 3-year past paper trend summary",
  "examPattern": "MCQs, Short Questions, and Long Questions marks & weightage pattern",
  "repeatedQuestions": [
    { "question": "Most frequently repeated question", "frequency": "Repeated across years", "marks": "4-5 Marks" }
  ],
  "importantTopics": [
    { "topic": "High-weightage Topic", "weightagePercent": 30, "reason": "Why this topic appears repeatedly" }
  ],
  "recommendations": ["Preparation strategy 1", "Preparation strategy 2", "Preparation strategy 3"]
}`;

    const analysis = await this.gemini.generate({ prompt, expectJson: true });
    return {
      papersCount: matched.length,
      yearsCovered: Array.from(new Set(matched.map((m: any) => m.examYear))),
      analysis,
    };
  }

  async analyzePastPaper(
    userId: string,
    file: any,
    body: { className?: string; subject?: string },
  ) {
    if (!file) {
      throw new BadRequestException(
        'Please upload a Past Paper PDF or scanned image.',
      );
    }

    const allowed = [
      'application/pdf',
      'image/jpeg',
      'image/png',
      'image/webp',
    ];
    if (!allowed.includes(file.mimetype)) {
      throw new BadRequestException('Only PDF, JPG, PNG, or WEBP allowed.');
    }

    const cloudRes: any = await new Promise((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        { folder: 'paperpilot/student-analysis', resource_type: 'auto' },
        (err, res) => (err ? reject(err) : resolve(res)),
      );
      stream.end(file.buffer);
    });

    await this.fileModel.create({
      userId,
      url: cloudRes.secure_url,
      publicId: cloudRes.public_id,
      originalName: file.originalname,
      mimeType: file.mimetype,
      sizeBytes: file.size,
      category: 'analysis',
    });

    const prompt = `Perform OCR and detailed board exam analysis on this uploaded past paper (${body.className || 'Class 9-12'} ${body.subject || ''}).
Return STRICT JSON:
{
  "summary": "Overall paper difficulty, pattern, and marks distribution summary",
  "repeatedQuestions": [
    { "question": "Extracted important/repeated question", "frequency": "High Priority", "marks": "4-5 Marks" }
  ],
  "importantTopics": [
    { "topic": "Topic Name", "weightagePercent": 25, "reason": "Why this topic matters" }
  ],
  "recommendations": [
    "Actionable exam preparation recommendation 1",
    "Actionable exam preparation recommendation 2",
    "Actionable exam preparation recommendation 3"
  ]
}`;

    const aiAnalysis = await this.gemini.generate({
      prompt,
      inlineData: {
        mimeType: file.mimetype,
        base64Data: file.buffer.toString('base64'),
      },
      expectJson: true,
    });

    const saved = await this.analysisModel.create({
      userId,
      fileName: file.originalname,
      fileUrl: cloudRes.secure_url,
      fileType: file.mimetype === 'application/pdf' ? 'pdf' : 'image',
      className: body.className || 'Class 9',
      subject: body.subject || 'General',
      summary: aiAnalysis.summary || '',
      repeatedQuestions: Array.isArray(aiAnalysis.repeatedQuestions)
        ? aiAnalysis.repeatedQuestions
        : [],
      importantTopics: Array.isArray(aiAnalysis.importantTopics)
        ? aiAnalysis.importantTopics
        : [],
      recommendations: Array.isArray(aiAnalysis.recommendations)
        ? aiAnalysis.recommendations
        : [],
    });

    return { ok: true, analysis: saved };
  }

  async getMyAnalyses(userId: string) {
    return this.analysisModel.find({ userId }).sort({ createdAt: -1 }).lean();
  }

  // 4. PUBLISHED AI GENERATED PAPERS FOR STUDENTS (Teacher-published only)
  async getPublishedGeneratedPapers(className?: string) {
    const query: any = { isPublished: true, isPersonalized: { $ne: true } };
    if (className && className !== 'All') {
      query.className = className;
    }
    return this.genPaperModel.find(query).sort({ createdAt: -1 }).lean();
  }

  // 5. WEAKNESS DETECTION & STUDENT PERFORMANCE ANALYTICS
  async getWeaknessReport(userId: string) {
    const [weaknesses, quizzes, progress, lectures, profile, personalizedPapers] =
      await Promise.all([
        this.weaknessModel
          .find({ userId })
          .sort({ priorityScore: -1, accuracy: 1 })
          .lean(),
        this.quizModel.find({ userId }).sort({ createdAt: -1 }).lean(),
        this.progressModel.find({ userId }).lean(),
        this.lectureModel
          .find({ isPublished: true })
          .populate('classId', 'name')
          .populate('subjectId', 'name')
          .populate('chapterId', 'number title')
          .lean(),
        this.profileModel.findOne({ userId }).lean(),
        this.genPaperModel
          .find({ userId })
          .sort({ createdAt: -1 })
          .limit(12)
          .lean(),
      ]);

    const subjMap = new Map<string, { totalPct: number; count: number }>();
    for (const q of quizzes) {
      const cur = subjMap.get(q.subject) || { totalPct: 0, count: 0 };
      cur.totalPct += q.percentage || 0;
      cur.count += 1;
      subjMap.set(q.subject, cur);
    }

    const subjectAverages = Array.from(subjMap.entries()).map(([name, s]) => ({
      name,
      score: Math.round(s.totalPct / s.count),
      attempts: s.count,
      learningLevel: classifyLearningLevel(Math.round(s.totalPct / s.count)),
    }));

    const overallPerformancePercentage =
      quizzes.length > 0
        ? Math.round(
            quizzes.reduce((acc, q) => acc + (q.percentage || 0), 0) /
              quizzes.length,
          )
        : 0;

    const learningLevel = classifyLearningLevel(overallPerformancePercentage);

    const enrichedTopics = weaknesses.map((w: any, index: number) => {
      const acc = Number(w.accuracy) || 0;
      const status =
        w.status || (acc < 50 ? 'Weak' : acc < 80 ? 'Moderate' : 'Strong');
      const priorityRank = index + 1;
      const priorityLabel =
        acc < 50
          ? 'High Priority'
          : acc < 80
            ? 'Medium Priority'
            : 'Mastered';
      return {
        ...w,
        status,
        priorityRank,
        priorityLabel,
      };
    });

    const strongTopics = enrichedTopics.filter((t) => t.accuracy >= 80);
    const moderateTopics = enrichedTopics.filter(
      (t) => t.accuracy >= 50 && t.accuracy < 80,
    );
    const weakTopics = enrichedTopics
      .filter((t) => t.accuracy < 80)
      .sort(
        (a, b) =>
          (b.priorityScore || 0) - (a.priorityScore || 0) ||
          a.accuracy - b.accuracy,
      );

    const studentClass = profile?.className || 'Class 9';
    const targetedPreparationPlan = weakTopics.slice(0, 6).map((wt, idx) => {
      const matchedLecture =
        lectures.find((lec: any) => {
          const sameClass =
            !lec.classId?.name || lec.classId.name === (wt.className || studentClass);
          const sameSubject =
            lec.subjectId?.name?.toLowerCase() === wt.subject?.toLowerCase();
          const chMatch =
            wt.chapter &&
            lec.chapterId?.title
              ?.toLowerCase()
              .includes(wt.chapter.toLowerCase());
          const topMatch =
            wt.topic &&
            (lec.topic?.toLowerCase().includes(wt.topic.toLowerCase()) ||
              lec.title?.toLowerCase().includes(wt.topic.toLowerCase()));
          return sameClass && sameSubject && (chMatch || topMatch);
        }) ||
        lectures.find(
          (lec: any) =>
            lec.subjectId?.name?.toLowerCase() === wt.subject?.toLowerCase(),
        ) ||
        null;

      const recommendedDifficulty = wt.accuracy < 50 ? 'Easy' : 'Medium';

      return {
        step: idx + 1,
        priority: wt.priorityLabel,
        subject: wt.subject,
        className: wt.className || studentClass,
        chapter: wt.chapter || 'Core Syllabus',
        topic: wt.topic,
        currentAccuracy: wt.accuracy,
        targetAccuracy: 80,
        actionPlan:
          wt.accuracy < 50
            ? `Rebuild foundational concepts for "${wt.topic}" before attempting hard board questions.`
            : `Strengthen problem-solving speed & accuracy on "${wt.topic}" with targeted medium practice.`,
        matchedLecture: matchedLecture
          ? {
              id: matchedLecture._id.toString(),
              title: matchedLecture.title,
              chapterTitle:
                (matchedLecture.chapterId as any)?.title || wt.chapter,
              duration: matchedLecture.duration,
              hasVideoLink: Boolean(
                matchedLecture.youtubeUrl || matchedLecture.playlistUrl,
              ),
            }
          : null,
        practiceDrill: {
          className: wt.className || studentClass,
          subject: wt.subject,
          chapter: wt.chapter || 'All Chapters',
          topic: wt.topic,
          difficulty: recommendedDifficulty,
        },
      };
    });

    return {
      overallReadiness: overallPerformancePercentage,
      overallPerformancePercentage,
      learningLevel,
      totalQuizzes: quizzes.length,
      completedLectures: progress.filter((p) => p.completed).length,
      subjectAverages,
      strongSubjects: subjectAverages.filter((s) => s.score >= 70),
      weakSubjects: subjectAverages.filter((s) => s.score < 70),
      strongTopics,
      moderateTopics,
      weakTopics,
      allTopicDiagnostics: enrichedTopics,
      targetedPreparationPlan,
      personalizedPapers,
    };
  }

  async recalculateWeakness(userId: string) {
    const quizzes = await this.quizModel.find({ userId }).lean();
    if (quizzes.length === 0) {
      return {
        ok: true,
        message: 'Attempt at least 1 AI Quiz first so AI can analyze your weaknesses.',
      };
    }

    const report = await this.getWeaknessReport(userId);
    const summaryText = quizzes
      .slice(0, 10)
      .map(
        (q) =>
          `${q.subject} (${q.chapter}): ${q.percentage}% [${q.learningLevel || classifyLearningLevel(q.percentage)}]`,
      )
      .join('; ');

    const weakList = report.weakTopics
      .slice(0, 6)
      .map((w: any) => `${w.subject} - ${w.topic} (${w.accuracy}%)`)
      .join(', ');

    const aiInsight = await this.gemini.generate({
      prompt: `Analyze this student's performance:
Overall Performance: ${report.overallPerformancePercentage}% (${report.learningLevel})
Recent Quizzes: ${summaryText}
Weak Topics Ranked by Priority: ${weakList || 'None flagged below 80%'}
Provide a concise, structured 3-step recovery plan tailored to their learning level (${report.learningLevel}) with actionable revision advice per weak topic.`,
    });

    return { ok: true, aiSummary: aiInsight };
  }

  // 6. CASE-BASED & PERSONALIZED QUESTION PAPER GENERATOR
  getPaperCategories() {
    return {
      categories: PAPER_CATEGORIES,
      difficulties: DIFFICULTY_LEVELS,
      learningLevels: [
        {
          id: 'Beginner',
          range: '< 50%',
          description:
            'Foundational concept-building questions, definitions, and guided numericals.',
        },
        {
          id: 'Intermediate',
          range: '50% - 79%',
          description:
            'Mixed conceptual reasoning, application questions, and board-level numericals.',
        },
        {
          id: 'Advanced',
          range: '>= 80%',
          description:
            'Exam-level challenge with analytical MCQs, derivations, and complex board problems.',
        },
      ],
    };
  }

  async generateCasePaper(
    userId: string,
    body: {
      className: string;
      boardName?: string;
      subjectName: string;
      category?: string;
      difficulty?: string;
      selectedChapters?: string[];
      chapters?: string;
      mcqCount?: number;
      shortCount?: number;
      longCount?: number;
      totalMarks?: number;
      timeAllowed?: string;
      teacherPrompt?: string;
      savePaper?: boolean;
    },
  ) {
    const category = normalizeCategory(body.category);
    const difficulty = normalizeDifficulty(body.difficulty);

    let weakTopicsForCase: string[] = [];
    if (category === 'WEAK_TOPICS_FOCUS') {
      const userWeak = await this.weaknessModel
        .find({ userId, subject: body.subjectName, accuracy: { $lt: 80 } })
        .sort({ priorityScore: -1, accuracy: 1 })
        .limit(5)
        .lean();
      weakTopicsForCase = userWeak.map((w) => w.topic);
    }

    const generated = await this.syllabusPaper.generateStructuredPaper({
      className: body.className || 'Class 9',
      boardName: body.boardName || 'FBISE',
      subjectName: body.subjectName || 'Physics',
      category,
      difficulty,
      selectedChapters: body.selectedChapters,
      chaptersText: body.chapters,
      mcqCount: body.mcqCount,
      shortCount: body.shortCount,
      longCount: body.longCount,
      totalMarks: body.totalMarks,
      timeAllowed: body.timeAllowed,
      teacherPrompt: body.teacherPrompt,
      personalization:
        category === 'WEAK_TOPICS_FOCUS' && weakTopicsForCase.length > 0
          ? {
              enabled: true,
              performancePercentage: 55,
              learningLevel: 'Intermediate',
              weakTopics: weakTopicsForCase,
              weakTopicWeightage: 70,
            }
          : undefined,
    });

    const saved = await this.genPaperModel.create({
      userId: new Types.ObjectId(userId),
      title: generated.paperContent.title,
      className: generated.className,
      boardName: generated.boardName,
      subjectName: generated.subjectName,
      chapters: generated.chaptersLabel,
      category: generated.category,
      difficulty: generated.difficulty,
      totalMarks: generated.totalMarks,
      timeAllowed: generated.timeAllowed,
      mcqCount: generated.mcqCount,
      shortCount: generated.shortCount,
      longCount: generated.longCount,
      teacherPrompt: body.teacherPrompt || '',
      paperContent: generated.paperContent,
      isPersonalized: false,
      personalizationMeta: null,
      syllabusValidation: generated.syllabusValidation,
      isPublished: false,
    });

    return { ok: true, paper: saved };
  }

  async generatePersonalizedPaper(
    userId: string,
    body: {
      className?: string;
      boardName?: string;
      subjectName?: string;
      category?: string;
      selectedChapters?: string[];
      chapters?: string;
      mcqCount?: number;
      shortCount?: number;
      longCount?: number;
      weakTopicWeightage?: number;
      useManualOverride?: boolean;
      manualPerformancePercentage?: number;
      manualLearningLevel?: string;
      manualWeakTopics?: string[] | string;
    },
  ) {
    const profile = await this.profileModel.findOne({ userId }).lean();
    const className = body.className || profile?.className || 'Class 9';
    const boardName = body.boardName || profile?.boardName || 'FBISE';
    const subjectName =
      body.subjectName || (profile?.subjects && profile.subjects[0]) || 'Physics';

    let performancePercentage = 0;
    let learningLevel: 'Beginner' | 'Intermediate' | 'Advanced' = 'Beginner';
    let weakTopics: string[] = [];
    let strongTopics: string[] = [];
    let dataSource = 'STORED_PERFORMANCE';

    if (body.useManualOverride) {
      dataSource = 'MANUAL_OVERRIDE';
      performancePercentage = Math.max(
        0,
        Math.min(100, Number(body.manualPerformancePercentage ?? 45)),
      );
      const rawLevel = (body.manualLearningLevel || '').trim();
      learningLevel =
        rawLevel === 'Beginner' ||
        rawLevel === 'Intermediate' ||
        rawLevel === 'Advanced'
          ? rawLevel
          : classifyLearningLevel(performancePercentage);

      weakTopics = Array.isArray(body.manualWeakTopics)
        ? body.manualWeakTopics.map((s) => String(s).trim()).filter(Boolean)
        : String(body.manualWeakTopics || '')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
    } else {
      const [subjectQuizzes, allQuizzes, subjectWeaknesses, allWeaknesses] =
        await Promise.all([
          this.quizModel
            .find({ userId, subject: subjectName })
            .sort({ createdAt: -1 })
            .lean(),
          this.quizModel.find({ userId }).sort({ createdAt: -1 }).lean(),
          this.weaknessModel
            .find({ userId, subject: subjectName })
            .sort({ priorityScore: -1, accuracy: 1 })
            .lean(),
          this.weaknessModel
            .find({ userId })
            .sort({ priorityScore: -1, accuracy: 1 })
            .lean(),
        ]);

      const targetQuizzes =
        subjectQuizzes.length > 0 ? subjectQuizzes : allQuizzes;
      const targetWeaknesses =
        subjectWeaknesses.length > 0 ? subjectWeaknesses : allWeaknesses;

      if (targetQuizzes.length > 0) {
        performancePercentage = Math.round(
          targetQuizzes.reduce((acc, q) => acc + (q.percentage || 0), 0) /
            targetQuizzes.length,
        );
        learningLevel = classifyLearningLevel(performancePercentage);
        weakTopics = targetWeaknesses
          .filter((w: any) => w.accuracy < 80)
          .slice(0, 6)
          .map((w: any) => w.topic);
        strongTopics = targetWeaknesses
          .filter((w: any) => w.accuracy >= 80)
          .slice(0, 4)
          .map((w: any) => w.topic);
      } else {
        dataSource = 'SYLLABUS_BASELINE';
        performancePercentage = 50;
        learningLevel = 'Intermediate';
      }
    }

    const difficulty =
      learningLevel === 'Beginner'
        ? 'EASY'
        : learningLevel === 'Intermediate'
          ? 'MEDIUM'
          : 'HARD';

    const category = normalizeCategory(body.category || 'WEAK_TOPICS_FOCUS');
    const weakTopicWeightage = Math.min(
      75,
      Math.max(60, Number(body.weakTopicWeightage) || 70),
    );

    const generated = await this.syllabusPaper.generateStructuredPaper({
      className,
      boardName,
      subjectName,
      category,
      difficulty,
      selectedChapters: body.selectedChapters,
      chaptersText: body.chapters,
      mcqCount: body.mcqCount || 10,
      shortCount: body.shortCount || 6,
      longCount: body.longCount || 2,
      personalization: {
        enabled: true,
        performancePercentage,
        learningLevel,
        weakTopics,
        strongTopics,
        weakTopicWeightage,
      },
    });

    const personalizationMeta = {
      dataSource,
      performancePercentage,
      learningLevel,
      targetWeakTopics: weakTopics,
      strongTopics,
      targetWeakTopicWeightage: weakTopicWeightage,
      actualWeakTopicWeightage:
        generated.syllabusValidation.weakTopicFocusPercentage,
    };

    const saved = await this.genPaperModel.create({
      userId: new Types.ObjectId(userId),
      title: `Personalized ${learningLevel} Paper: ${generated.className} ${generated.subjectName}`,
      className: generated.className,
      boardName: generated.boardName,
      subjectName: generated.subjectName,
      chapters: generated.chaptersLabel,
      category: generated.category,
      difficulty: generated.difficulty,
      totalMarks: generated.totalMarks,
      timeAllowed: generated.timeAllowed,
      mcqCount: generated.mcqCount,
      shortCount: generated.shortCount,
      longCount: generated.longCount,
      teacherPrompt: `Personalized for ${learningLevel} (${performancePercentage}%)`,
      paperContent: generated.paperContent,
      isPersonalized: true,
      personalizationMeta,
      syllabusValidation: generated.syllabusValidation,
      isPublished: false,
    });

    return { ok: true, paper: saved };
  }

  async getMyPersonalizedPapers(userId: string) {
    return this.genPaperModel
      .find({ userId: new Types.ObjectId(userId) })
      .sort({ createdAt: -1 })
      .limit(25)
      .lean();
  }

  async submitPaperAttempt(
    userId: string,
    paperId: string,
    body: { answers?: Record<string, number>; timeTakenSeconds?: number },
  ) {
    if (!Types.ObjectId.isValid(paperId)) {
      throw new BadRequestException('Invalid paper ID.');
    }
    const paper = await this.genPaperModel.findById(paperId).lean();
    if (!paper) {
      throw new NotFoundException('Question paper not found.');
    }

    const mcqs: any[] = paper.paperContent?.sectionA_mcqs || [];
    if (mcqs.length === 0) {
      throw new BadRequestException('This paper has no interactive MCQs to submit.');
    }

    const questions = mcqs.map((m, idx) => ({
      id: m.id || `mcq-${idx + 1}`,
      question: m.question,
      options: m.options || [],
      correctIndex: Number(m.correctIndex) || 0,
      chapter: m.chapter || paper.chapters || 'General',
      topic: m.topic || m.chapter || paper.subjectName,
      difficulty: m.difficulty || paper.difficulty || 'MEDIUM',
      explanation: m.explanation || '',
    }));

    return this.submitQuiz(userId, {
      className: paper.className,
      board: paper.boardName,
      subject: paper.subjectName,
      chapter: paper.chapters || 'All Chapters',
      difficulty: paper.difficulty || 'MEDIUM',
      questionType: paper.isPersonalized
        ? 'Personalized Paper MCQs'
        : `Case Paper (${paper.category})`,
      timeTakenSeconds: Number(body.timeTakenSeconds) || 0,
      questions,
      answers: body.answers || {},
      sourceType: paper.isPersonalized ? 'PERSONALIZED_PAPER' : 'CASE_PAPER',
      paperId: paper._id.toString(),
    });
  }
}