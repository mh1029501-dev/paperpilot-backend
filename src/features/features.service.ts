import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { Model } from 'mongoose';
import { v2 as cloudinary } from 'cloudinary';
import {
  ClassLevel,
  ClassLevelDocument,
  Subject,
  SubjectDocument,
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
} from '../schemas/schemas';
import { GeminiService } from '../ai/gemini.service';

@Injectable()
export class FeaturesService {
  constructor(
    private config: ConfigService,
    private gemini: GeminiService,
    @InjectModel(ClassLevel.name) private classModel: Model<ClassLevelDocument>,
    @InjectModel(Subject.name) private subjectModel: Model<SubjectDocument>,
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
  ) {
    cloudinary.config({
      cloud_name: this.config.get<string>('CLOUDINARY_CLOUD_NAME'),
      api_key: this.config.get<string>('CLOUDINARY_API_KEY'),
      api_secret: this.config.get<string>('CLOUDINARY_API_SECRET'),
    });
  }

  // 1. AI STUDY ASSISTANT (Live Gemini AI + Persistent Chat History)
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

    const sessionId = body.sessionId || `session-${Date.now()}`;
    const sessionTitle =
      body.sessionTitle || `${body.className} ${body.subject}`;

    await this.chatModel.create({
      userId,
      sessionId,
      sessionTitle,
      className: body.className || 'Class 9',
      subject: body.subject || 'Physics',
      chapter: body.chapter || '',
      topic: body.topic || '',
      role: 'user',
      content: query,
    });

    const history = await this.chatModel
      .find({ userId, sessionId })
      .sort({ createdAt: -1 })
      .limit(6)
      .lean();

    const historyText = history
      .reverse()
      .map((h) => `${h.role === 'user' ? 'Student' : 'Tutor'}: ${h.content}`)
      .join('\n');

    const systemInstruction = `You are PaperPilot AI Study Assistant for Pakistani Class 9th-12th Board Students.
Context: ${body.className}, Subject: ${body.subject}, Chapter: ${body.chapter || 'General'}, Topic: ${body.topic || 'General'}.
Explain clearly in simple English with bullet points, formulas, examples, and board exam marking tips.`;

    const aiReply = await this.gemini.generate({
      prompt: `Recent Conversation:\n${historyText}\n\nRespond helpfully to the student's latest question.`,
      systemInstruction,
    });

    const savedReply = await this.chatModel.create({
      userId,
      sessionId,
      sessionTitle,
      className: body.className || 'Class 9',
      subject: body.subject || 'Physics',
      chapter: body.chapter || '',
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

  // 2. AI QUIZ GENERATOR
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
    const count = Math.min(10, Math.max(3, Number(body.questionCount) || 5));

    const prompt = `Generate ${count} exam-style multiple-choice questions for a Pakistani Board student.
Class: ${body.className}
Board: ${body.board || 'FBISE'}
Subject: ${body.subject}
Chapter: ${body.chapter || 'All Chapters'}
Topic Focus: ${body.topic || 'Important Board Topics'}
Difficulty: ${body.difficulty || 'Medium'}
Style: ${body.questionType || 'MCQs'}

Return STRICT JSON:
{
  "questions": [
    {
      "id": "q1",
      "question": "Question text here",
      "options": ["Option A", "Option B", "Option C", "Option D"],
      "correctIndex": 0,
      "topic": "Specific Topic Name",
      "pastPaperRef": "Board Trend (e.g. FBISE Pattern)",
      "explanation": "Clear 1-2 line explanation of the correct answer"
    }
  ]
}`;

    const data = await this.gemini.generate({ prompt, expectJson: true });
    const questions = Array.isArray(data?.questions) ? data.questions : [];
    if (questions.length === 0) {
      throw new BadRequestException('Could not generate quiz. Please try again.');
    }

    return { questions };
  }

  async submitQuiz(userId: string, body: any) {
    const questions: any[] = Array.isArray(body.questions) ? body.questions : [];
    const answers: Record<string, number> = body.answers || {};

    if (questions.length === 0) {
      throw new BadRequestException('No quiz questions submitted.');
    }

    let correctCount = 0;
    const topicStats = new Map<string, { correct: number; total: number }>();

    const evaluatedQuestions = questions.map((q, idx) => {
      const key = q.id || `q${idx + 1}`;
      const selected = answers[key] !== undefined ? Number(answers[key]) : null;
      const isCorrect = selected === Number(q.correctIndex);
      if (isCorrect) correctCount++;

      const topicName = q.topic || body.topic || body.chapter || body.subject;
      const tStat = topicStats.get(topicName) || { correct: 0, total: 0 };
      tStat.total += 1;
      if (isCorrect) tStat.correct += 1;
      topicStats.set(topicName, tStat);

      return {
        ...q,
        userSelectedIndex: selected,
        isCorrect,
      };
    });

    const totalQuestions = questions.length;
    const totalMarks = totalQuestions * 2;
    const score = correctCount * 2;
    const percentage = Math.round((correctCount / totalQuestions) * 100);

    const attempt = await this.quizModel.create({
      userId,
      className: body.className || 'Class 9',
      board: body.board || 'FBISE',
      subject: body.subject || 'Physics',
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
    });

    for (const [topicName, stat] of topicStats.entries()) {
      const accuracy = Math.round((stat.correct / stat.total) * 100);
      await this.weaknessModel.findOneAndUpdate(
        { userId, subject: body.subject, topic: topicName },
        {
          userId,
          subject: body.subject,
          chapter: body.chapter || 'General',
          topic: topicName,
          accuracy,
          pattern:
            accuracy < 50
              ? 'Conceptual Gap'
              : accuracy < 75
              ? 'Needs Practice'
              : 'Strong Topic',
          recommendation:
            accuracy < 75
              ? `Your accuracy in ${topicName} is ${accuracy}%. Re-watch the chapter lecture and ask AI Assistant for worked examples.`
              : `Good mastery (${accuracy}%) in ${topicName}. Keep revising with past papers.`,
        },
        { new: true, upsert: true },
      );
    }

    return { attempt };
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

  // 4. PUBLISHED AI GENERATED PAPERS FOR STUDENTS
  async getPublishedGeneratedPapers(className?: string) {
    const query: any = { isPublished: true };
    if (className && className !== 'All') {
      query.className = className;
    }
    return this.genPaperModel.find(query).sort({ createdAt: -1 }).lean();
  }

  // 5. WEAKNESS DETECTION
  async getWeaknessReport(userId: string) {
    const [weaknesses, quizzes, progress] = await Promise.all([
      this.weaknessModel.find({ userId }).sort({ accuracy: 1 }).lean(),
      this.quizModel.find({ userId }).sort({ createdAt: -1 }).lean(),
      this.progressModel.find({ userId }).lean(),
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
    }));

    const overallReadiness =
      subjectAverages.length > 0
        ? Math.round(
            subjectAverages.reduce((acc, s) => acc + s.score, 0) /
              subjectAverages.length,
          )
        : 0;

    return {
      overallReadiness,
      totalQuizzes: quizzes.length,
      completedLectures: progress.filter((p) => p.completed).length,
      subjectAverages,
      strongSubjects: subjectAverages.filter((s) => s.score >= 70),
      weakSubjects: subjectAverages.filter((s) => s.score < 70),
      weakTopics: weaknesses,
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

    const summaryText = quizzes
      .slice(0, 10)
      .map((q) => `${q.subject} (${q.chapter}): ${q.percentage}%`)
      .join('; ');

    const aiInsight = await this.gemini.generate({
      prompt: `Analyze these student quiz results: ${summaryText}.
Provide 1 personalized motivational study recommendation per weak area.`,
    });

    return { ok: true, aiSummary: aiInsight };
  }
}