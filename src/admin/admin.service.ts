import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { Model } from 'mongoose';
import { v2 as cloudinary } from 'cloudinary';
import {
  User,
  UserDocument,
  StudentProfile,
  StudentProfileDocument,
  EducationBoard,
  EducationBoardDocument,
  ClassLevel,
  ClassLevelDocument,
  Subject,
  SubjectDocument,
  Chapter,
  ChapterDocument,
  RecordedLecture,
  RecordedLectureDocument,
  PastPaper,
  PastPaperDocument,
  QuizAttempt,
  QuizAttemptDocument,
  UploadedFile,
  UploadedFileDocument,
  GeneratedPaper,
  GeneratedPaperDocument,
} from '../schemas/schemas';
import { GeminiService } from '../ai/gemini.service';

@Injectable()
export class AdminService {
  constructor(
    private config: ConfigService,
    private gemini: GeminiService,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    @InjectModel(StudentProfile.name)
    private profileModel: Model<StudentProfileDocument>,
    @InjectModel(EducationBoard.name)
    private boardModel: Model<EducationBoardDocument>,
    @InjectModel(ClassLevel.name) private classModel: Model<ClassLevelDocument>,
    @InjectModel(Subject.name) private subjectModel: Model<SubjectDocument>,
    @InjectModel(Chapter.name) private chapterModel: Model<ChapterDocument>,
    @InjectModel(RecordedLecture.name)
    private lectureModel: Model<RecordedLectureDocument>,
    @InjectModel(PastPaper.name) private paperModel: Model<PastPaperDocument>,
    @InjectModel(QuizAttempt.name) private quizModel: Model<QuizAttemptDocument>,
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

  private async uploadToCloud(
    buffer: Buffer,
    folder: string,
    originalName: string,
    mimeType: string,
    sizeBytes: number,
    userId: string,
    category: string,
  ) {
    const cloudRes: any = await new Promise((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        { folder, resource_type: 'auto' },
        (err, result) => {
          if (err) reject(err);
          else resolve(result);
        },
      );
      stream.end(buffer);
    });

    await this.fileModel.create({
      userId,
      url: cloudRes.secure_url,
      publicId: cloudRes.public_id,
      originalName,
      mimeType,
      sizeBytes,
      category,
    });

    return cloudRes.secure_url as string;
  }

  async getOverview() {
    const [
      totalStudents,
      totalClasses,
      totalSubjects,
      totalLectures,
      totalPastPapers,
      totalQuizzes,
      totalUploadedFiles,
      recentUsers,
      recentPapers,
      recentLectures,
    ] = await Promise.all([
      this.userModel.countDocuments({ role: 'STUDENT' }),
      this.classModel.countDocuments(),
      this.subjectModel.countDocuments(),
      this.lectureModel.countDocuments(),
      this.paperModel.countDocuments(),
      this.quizModel.countDocuments(),
      this.fileModel.countDocuments(),
      this.userModel
        .find({ role: 'STUDENT' })
        .select('fullName email isActive createdAt')
        .sort({ createdAt: -1 })
        .limit(5)
        .lean(),
      this.paperModel
        .find()
        .populate('classId', 'name')
        .populate('subjectId', 'name')
        .sort({ createdAt: -1 })
        .limit(5)
        .lean(),
      this.lectureModel
        .find()
        .populate('classId', 'name')
        .populate('subjectId', 'name')
        .sort({ createdAt: -1 })
        .limit(5)
        .lean(),
    ]);

    return {
      stats: {
        totalStudents,
        totalClasses,
        totalSubjects,
        totalLectures,
        totalPastPapers,
        totalQuizzes,
        totalUploadedFiles,
      },
      recentUsers,
      recentPapers,
      recentLectures,
    };
  }

  async getAcademics() {
    const [classes, boards, subjects, chapters, lectures] = await Promise.all([
      this.classModel.find().sort({ order: 1 }).lean(),
      this.boardModel.find().sort({ name: 1 }).lean(),
      this.subjectModel
        .find()
        .populate('classId', 'name')
        .sort({ name: 1 })
        .lean(),
      this.chapterModel.find().sort({ number: 1 }).lean(),
      this.lectureModel
        .find()
        .populate('classId', 'name')
        .populate('subjectId', 'name')
        .populate('chapterId', 'number title')
        .sort({ createdAt: -1 })
        .lean(),
    ]);

    return { classes, boards, subjects, chapters, lectures };
  }

  // 1. Admin Uploads Book PDF -> AI Automatically Extracts Chapters, Topics & Important Topics
  async uploadAndExtractBook(
    adminId: string,
    file: any,
    body: {
      className: string;
      subjectName: string;
      description?: string;
      externalPdfUrl?: string;
      youtubePlaylistUrl?: string;
    },
  ) {
    const className = (body.className || 'Class 9').trim();
    const subjectName = (body.subjectName || '').trim();
    if (!subjectName) {
      throw new BadRequestException('Subject / Book name is required.');
    }

    let bookPdfUrl = (body.externalPdfUrl || '').trim();
    if (file) {
      if (file.mimetype !== 'application/pdf') {
        throw new BadRequestException('Book file must be a PDF.');
      }
      bookPdfUrl = await this.uploadToCloud(
        file.buffer,
        'paperpilot/books',
        file.originalname,
        file.mimetype,
        file.size,
        adminId,
        'past-paper',
      );
    }

    let cls = await this.classModel.findOne({ name: className });
    if (!cls) {
      const orderNum = parseInt(className.replace(/\D/g, ''), 10) || 1;
      cls = await this.classModel.create({
        name: className,
        subtitle: orderNum >= 11 ? 'Intermediate (HSSC)' : 'Matriculation (SSC)',
        order: orderNum,
        isActive: true,
      });
    }

    let subject = await this.subjectModel.findOne({
      name: subjectName,
      classId: cls._id,
    });
    if (!subject) {
      subject = await this.subjectModel.create({
        name: subjectName,
        classId: cls._id,
        description:
          body.description || `${className} ${subjectName} textbook & syllabus`,
        bookPdfUrl,
        isActive: true,
      });
    } else if (bookPdfUrl) {
      subject.bookPdfUrl = bookPdfUrl;
      await subject.save();
    }

    const aiPrompt = `You are a Pakistani Board Textbook Curriculum Extractor (Class 9th-12th).
Extract all chapters, clear student-friendly overviews, topics, and high-weightage important exam topics for "${className} ${subjectName}".
Return STRICT JSON:
{
  "chapters": [
    {
      "number": 1,
      "title": "Chapter Title",
      "overview": "2-3 sentence summary",
      "topics": ["Topic 1", "Topic 2", "Topic 3"],
      "importantTopics": ["Important Board Topic 1", "Important Topic 2"]
    }
  ]
}`;

    const extracted = await this.gemini.generate({
      prompt: aiPrompt,
      inlineData: file
        ? {
            mimeType: 'application/pdf',
            base64Data: file.buffer.toString('base64'),
          }
        : null,
      expectJson: true,
    });

    const chaptersList = Array.isArray(extracted?.chapters)
      ? extracted.chapters
      : [];

    let savedChaptersCount = 0;
    for (const ch of chaptersList) {
      const chNumber = Number(ch.number) || savedChaptersCount + 1;
      const chTitle = (ch.title || `Chapter ${chNumber}`).trim();

      const savedChapter = await this.chapterModel.findOneAndUpdate(
        { subjectId: subject._id, number: chNumber },
        {
          number: chNumber,
          title: chTitle,
          subjectId: subject._id,
          overview: ch.overview || '',
          topics: Array.isArray(ch.topics) ? ch.topics : [],
          importantTopics: Array.isArray(ch.importantTopics)
            ? ch.importantTopics
            : [],
          inShortSyllabus: true,
        },
        { new: true, upsert: true },
      );
      savedChaptersCount++;

      const existingLec = await this.lectureModel.findOne({
        chapterId: savedChapter._id,
      });
      if (!existingLec) {
        await this.lectureModel.create({
          title: `${className} ${subjectName} - Ch ${chNumber}: ${chTitle}`,
          description: ch.overview || `Video lecture for ${chTitle}`,
          youtubeUrl: '',
          playlistUrl: (body.youtubePlaylistUrl || '').trim(),
          duration: '30:00',
          instructor: 'PaperPilot Faculty',
          classId: cls._id,
          subjectId: subject._id,
          chapterId: savedChapter._id,
          topic: (ch.importantTopics && ch.importantTopics[0]) || chTitle,
          notes: `Important Topics: ${(ch.importantTopics || []).join(', ')}`,
          isPublished: true,
        });
      } else if (body.youtubePlaylistUrl) {
        existingLec.playlistUrl = body.youtubePlaylistUrl.trim();
        await existingLec.save();
      }
    }

    return {
      ok: true,
      message: `${className} ${subjectName} uploaded & ${savedChaptersCount} chapters extracted automatically!`,
      subject,
      chaptersCount: savedChaptersCount,
    };
  }

  // Apply one YouTube Playlist URL to ALL chapters of a Book at once
  async applyPlaylistToBook(subjectId: string, playlistUrl: string) {
    if (!playlistUrl?.trim()) {
      throw new BadRequestException('YouTube Playlist URL is required.');
    }
    const res = await this.lectureModel.updateMany(
      { subjectId },
      { playlistUrl: playlistUrl.trim() },
    );
    return {
      ok: true,
      message: `Playlist linked to ${res.modifiedCount} chapter lectures!`,
    };
  }

  async addClass(body: { name: string; subtitle?: string; order?: number }) {
    if (!body.name?.trim()) throw new BadRequestException('Class name required.');
    return this.classModel.create({
      name: body.name.trim(),
      subtitle: body.subtitle || '',
      order: Number(body.order) || 1,
    });
  }

  async deleteClass(id: string) {
    await this.classModel.findByIdAndDelete(id);
    return { ok: true };
  }

  async saveLecture(adminId: string, body: any, thumbnailFile?: any) {
    let thumbnailUrl = body.thumbnailUrl || '';
    if (thumbnailFile) {
      thumbnailUrl = await this.uploadToCloud(
        thumbnailFile.buffer,
        'paperpilot/thumbnails',
        thumbnailFile.originalname,
        thumbnailFile.mimetype,
        thumbnailFile.size,
        adminId,
        'thumbnail',
      );
    }

    if (body.id) {
      const updated = await this.lectureModel.findByIdAndUpdate(
        body.id,
        {
          title: body.title,
          description: body.description || '',
          youtubeUrl: body.youtubeUrl || '',
          playlistUrl: body.playlistUrl || '',
          ...(thumbnailUrl ? { thumbnailUrl } : {}),
          duration: body.duration || '30:00',
          instructor: body.instructor || 'PaperPilot Faculty',
          topic: body.topic || '',
          notes: body.notes || '',
          isPublished: body.isPublished !== 'false' && body.isPublished !== false,
        },
        { new: true },
      );
      if (!updated) throw new NotFoundException('Lecture not found.');
      return updated;
    }

    return this.lectureModel.create({
      title: body.title,
      description: body.description || '',
      youtubeUrl: body.youtubeUrl || '',
      playlistUrl: body.playlistUrl || '',
      thumbnailUrl,
      duration: body.duration || '30:00',
      instructor: body.instructor || 'PaperPilot Faculty',
      classId: body.classId,
      subjectId: body.subjectId,
      chapterId: body.chapterId,
      topic: body.topic || '',
      notes: body.notes || '',
      isPublished: body.isPublished !== 'false' && body.isPublished !== false,
    });
  }

  async deleteLecture(id: string) {
    await this.lectureModel.findByIdAndDelete(id);
    return { ok: true };
  }

  // 2. Past Papers Upload + AUTOMATIC AI OCR & Pattern Analysis
  async getPastPapers() {
    return this.paperModel
      .find()
      .populate('classId', 'name')
      .populate('boardId', 'name shortName')
      .populate('subjectId', 'name')
      .sort({ examYear: -1, createdAt: -1 })
      .lean();
  }

  async uploadPastPaper(adminId: string, file: any, body: any) {
    if (!file) {
      throw new BadRequestException('Please upload a Past Paper PDF or image.');
    }
    const isPdf = file.mimetype === 'application/pdf';
    const fileUrl = await this.uploadToCloud(
      file.buffer,
      'paperpilot/past-papers',
      file.originalname,
      file.mimetype,
      file.size,
      adminId,
      'past-paper',
    );

    // Automatically run Gemini AI OCR + Exam Analysis on the uploaded Past Paper
    let aiAnalysis: any = null;
    try {
      const prompt = `Perform OCR and board exam analysis on this uploaded past paper (${body.examYear || ''} ${body.examType || ''}).
Return STRICT JSON:
{
  "summary": "Brief summary of paper structure and difficulty",
  "examPattern": "Breakdown of MCQs, Short Questions, and Long Questions",
  "repeatedQuestions": [
    { "question": "Important/repeated question text", "frequency": "High Priority", "marks": "4-5 Marks" }
  ],
  "importantTopics": [
    { "topic": "Topic name", "weightagePercent": 25, "reason": "Why important" }
  ],
  "recommendations": ["Study recommendation 1", "Study recommendation 2"]
}`;
      aiAnalysis = await this.gemini.generate({
        prompt,
        inlineData: {
          mimeType: file.mimetype,
          base64Data: file.buffer.toString('base64'),
        },
        expectJson: true,
      });
    } catch {
      aiAnalysis = {
        summary: 'Paper uploaded successfully. Run Combined AI Analysis in Student Portal for pattern insights.',
        examPattern: 'Standard Board Pattern',
        repeatedQuestions: [],
        importantTopics: [],
        recommendations: [],
      };
    }

    const paper = await this.paperModel.create({
      title: body.title,
      classId: body.classId,
      boardId: body.boardId,
      subjectId: body.subjectId,
      examYear: Number(body.examYear) || new Date().getFullYear(),
      examType: body.examType === 'Supplementary' ? 'Supplementary' : 'Annual',
      totalMarks: Number(body.totalMarks) || 65,
      fileUrl,
      fileType: isPdf ? 'pdf' : 'image',
      aiAnalysis,
    });

    return { ok: true, paper };
  }

  async deletePastPaper(id: string) {
    await this.paperModel.findByIdAndDelete(id);
    return { ok: true };
  }

  // 3. NEW FEATURE: AI PAPER GENERATION FOR TEACHERS/ADMIN
  async generateExamPaperWithAi(body: {
    className: string;
    boardName: string;
    subjectName: string;
    chapters?: string;
    totalMarks: number;
    timeAllowed?: string;
    mcqCount: number;
    shortCount: number;
    longCount: number;
    teacherPrompt?: string;
  }) {
    const mcqCount = Math.max(0, Math.min(30, Number(body.mcqCount) || 12));
    const shortCount = Math.max(0, Math.min(20, Number(body.shortCount) || 8));
    const longCount = Math.max(0, Math.min(10, Number(body.longCount) || 3));

    const prompt = `You are a Pakistani Board Exam Paper Setter (${body.boardName || 'FBISE'}).
Generate a complete, authentic board exam question paper strictly following this teacher pattern:
- Class: ${body.className}
- Subject/Book: ${body.subjectName}
- Chapters Scope: ${body.chapters || 'Full Syllabus'}
- Total Marks: ${body.totalMarks || 65}
- Time Allowed: ${body.timeAllowed || '2 Hours 30 Mins'}
- Section A: ${mcqCount} Multiple Choice Questions (1 mark each)
- Section B: ${shortCount} Short Questions (3 marks each)
- Section C: ${longCount} Long / Essay / Numerical Questions (5-8 marks each)
- Special Teacher Instructions: ${body.teacherPrompt || 'Focus on important board exam topics and conceptual clarity.'}

Return STRICT JSON:
{
  "title": "Suggested Exam Paper Title",
  "instructions": "General exam instructions for students",
  "sectionA_mcqs": [
    { "number": 1, "question": "MCQ text", "options": ["Opt A", "Opt B", "Opt C", "Opt D"], "correctAnswer": "Opt A", "marks": 1 }
  ],
  "sectionB_short": [
    { "number": 1, "question": "Short question text", "marks": 3 }
  ],
  "sectionC_long": [
    { "number": 1, "question": "Long question text", "marks": 5 }
  ]
}`;

    const paperContent = await this.gemini.generate({
      prompt,
      expectJson: true,
    });

    return {
      ok: true,
      paperContent,
    };
  }

  async publishGeneratedPaper(body: any) {
    if (!body.title || !body.paperContent) {
      throw new BadRequestException('Paper title and content are required.');
    }

    const saved = await this.genPaperModel.create({
      title: body.title,
      className: body.className || 'Class 9',
      boardName: body.boardName || 'FBISE',
      subjectName: body.subjectName || 'Physics',
      chapters: body.chapters || 'All Chapters',
      totalMarks: Number(body.totalMarks) || 65,
      timeAllowed: body.timeAllowed || '2 Hours 30 Mins',
      mcqCount: Number(body.mcqCount) || 0,
      shortCount: Number(body.shortCount) || 0,
      longCount: Number(body.longCount) || 0,
      teacherPrompt: body.teacherPrompt || '',
      paperContent: body.paperContent,
      isPublished: body.isPublished !== false,
    });

    return { ok: true, paper: saved };
  }

  async getGeneratedPapersAdmin() {
    return this.genPaperModel.find().sort({ createdAt: -1 }).lean();
  }

  async toggleGeneratedPaper(id: string) {
    const doc = await this.genPaperModel.findById(id);
    if (!doc) throw new NotFoundException('Generated paper not found.');
    doc.isPublished = !doc.isPublished;
    await doc.save();
    return { ok: true, isPublished: doc.isPublished };
  }

  async deleteGeneratedPaper(id: string) {
    await this.genPaperModel.findByIdAndDelete(id);
    return { ok: true };
  }

  // Student Management
  async getStudents(search = '') {
    const query: any = { role: 'STUDENT' };
    if (search.trim()) {
      query.$or = [
        { fullName: { $regex: search.trim(), $options: 'i' } },
        { email: { $regex: search.trim(), $options: 'i' } },
      ];
    }

    const students = await this.userModel
      .find(query)
      .select('-passwordHash')
      .sort({ createdAt: -1 })
      .lean();

    const profiles = await this.profileModel.find().lean();
    const profileMap = new Map(profiles.map((p: any) => [p.userId.toString(), p]));

    return students.map((st: any) => ({
      id: st._id.toString(),
      fullName: st.fullName,
      email: st.email,
      isActive: st.isActive,
      createdAt: st.createdAt,
      profile: profileMap.get(st._id.toString()) || null,
    }));
  }

  async toggleStudentStatus(id: string) {
    const user = await this.userModel.findById(id);
    if (!user || user.role !== 'STUDENT') {
      throw new NotFoundException('Student not found.');
    }
    user.isActive = !user.isActive;
    await user.save();
    return { ok: true, isActive: user.isActive };
  }
}