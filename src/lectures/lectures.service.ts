import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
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
  StudentProfile,
  StudentProfileDocument,
  WeaknessReport,
  WeaknessReportDocument,
} from '../schemas/schemas';
import { FULL_CURRICULUM } from './curriculum.data';
import { GeminiService } from '../ai/gemini.service';

@Injectable()
export class LecturesService {
  constructor(
    private gemini: GeminiService,
    @InjectModel(ClassLevel.name) private classModel: Model<ClassLevelDocument>,
    @InjectModel(Subject.name) private subjectModel: Model<SubjectDocument>,
    @InjectModel(Chapter.name) private chapterModel: Model<ChapterDocument>,
    @InjectModel(RecordedLecture.name)
    private lectureModel: Model<RecordedLectureDocument>,
    @InjectModel(LectureProgress.name)
    private progressModel: Model<LectureProgressDocument>,
    @InjectModel(StudentProfile.name)
    private profileModel: Model<StudentProfileDocument>,
    @InjectModel(WeaknessReport.name)
    private weaknessModel: Model<WeaknessReportDocument>,
  ) {}

  async seedFullCurriculum() {
    let createdClasses = 0;
    let createdSubjects = 0;
    let createdChapters = 0;
    let createdLectures = 0;

    for (const clsSpec of FULL_CURRICULUM) {
      let cls = await this.classModel.findOne({ name: clsSpec.name });
      if (!cls) {
        cls = await this.classModel.create({
          name: clsSpec.name,
          subtitle: clsSpec.subtitle,
          order: clsSpec.order,
          isActive: true,
        });
        createdClasses++;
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
          createdSubjects++;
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
            createdChapters++;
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
                videoUrl: '',
                videoSource: 'YOUTUBE',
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
              createdLectures++;
            }
          }
        }
      }
    }

    return {
      ok: true,
      message: 'Full Class 9-12 curriculum synchronized!',
      createdClasses,
      createdSubjects,
      createdChapters,
      createdLectures,
    };
  }

  async getStudentCurriculum(userId: string, selectedClassName?: string) {
    const classCount = await this.classModel.countDocuments();
    if (classCount < 4) {
      await this.seedFullCurriculum();
    }

    const [
      classes,
      subjects,
      chapters,
      lectures,
      progressList,
      profile,
      weaknesses,
    ] = await Promise.all([
      this.classModel.find({ isActive: true }).sort({ order: 1 }).lean(),
      this.subjectModel.find({ isActive: true }).sort({ name: 1 }).lean(),
      this.chapterModel.find().sort({ number: 1 }).lean(),
      this.lectureModel.find({ isPublished: true }).lean(),
      this.progressModel.find({ userId }).lean(),
      this.profileModel.findOne({ userId }).lean(),
      this.weaknessModel.find({ userId }).sort({ accuracy: 1 }).lean(),
    ]);

    const progressMap = new Map<string, any>();
    for (const p of progressList) {
      progressMap.set(p.lectureId.toString(), p);
    }

    const lectureByChapter = new Map<string, any[]>();
    for (const lec of lectures) {
      const key = lec.chapterId.toString();
      const arr = lectureByChapter.get(key) || [];
      const prog = progressMap.get(lec._id.toString());
      arr.push({
        ...lec,
        id: lec._id.toString(),
        progressPercent: prog?.progressPercent || 0,
        completed: prog?.completed || false,
        lastWatchedAt: prog?.lastWatchedAt || null,
        hasVideoLink: Boolean(
          lec.youtubeUrl || lec.videoUrl || lec.playlistUrl,
        ),
      });
      lectureByChapter.set(key, arr);
    }

    const targetClass =
      selectedClassName || profile?.className || classes[0]?.name || 'Class 9';

    const hierarchy = classes.map((cls) => {
      const classSubjects = subjects
        .filter((s) => s.classId.toString() === cls._id.toString())
        .map((subj) => {
          const subjChapters = chapters
            .filter((ch) => ch.subjectId.toString() === subj._id.toString())
            .map((ch) => {
              const chLectures = lectureByChapter.get(ch._id.toString()) || [];
              const completedCount = chLectures.filter((l) => l.completed).length;
              return {
                id: ch._id.toString(),
                number: ch.number,
                title: ch.title,
                overview: ch.overview || '',
                topics: ch.topics || [],
                importantTopics: ch.importantTopics || [],
                bookId: ch.bookId ? ch.bookId.toString() : null,
                analysisStatus: ch.analysisStatus || 'PENDING',
                isAnalysisPublished: Boolean(ch.isAnalysisPublished),
                lectures: chLectures,
                completed:
                  chLectures.length > 0 && completedCount === chLectures.length,
              };
            });

          const totalLectures = subjChapters.reduce(
            (sum, c) => sum + c.lectures.length,
            0,
          );
          const completedLectures = subjChapters.reduce(
            (sum, c) => sum + c.lectures.filter((l) => l.completed).length,
            0,
          );
          const progressPercent =
            totalLectures > 0
              ? Math.round((completedLectures / totalLectures) * 100)
              : 0;

          return {
            id: subj._id.toString(),
            name: subj.name,
            description: subj.description,
            bookPdfUrl: subj.bookPdfUrl || '',
            chaptersCount: subjChapters.length,
            totalLectures,
            completedLectures,
            progressPercent,
            chapters: subjChapters,
          };
        });

      return {
        id: cls._id.toString(),
        name: cls.name,
        subtitle: cls.subtitle,
        books: classSubjects,
      };
    });

    const activeClassData =
      hierarchy.find((c) => c.name === targetClass) || hierarchy[0];

    const recommendations: any[] = [];
    if (activeClassData) {
      for (const w of weaknesses.slice(0, 2)) {
        const matchedBook = activeClassData.books.find(
          (b) => b.name.toLowerCase() === w.subject.toLowerCase(),
        );
        if (matchedBook) {
          const matchedCh =
            matchedBook.chapters.find((ch) =>
              w.chapter?.toLowerCase().includes(ch.title.toLowerCase()),
            ) || matchedBook.chapters[0];
          const recLec = matchedCh?.lectures[0];
          if (recLec && !recLec.completed) {
            recommendations.push({
              priority: 'Weak Topic Fix',
              reason: `Your score in ${w.subject} (${w.topic}) is ${w.accuracy}%. Watch this lecture first.`,
              bookName: matchedBook.name,
              chapterTitle: `Ch ${matchedCh.number}: ${matchedCh.title}`,
              lectureId: recLec.id,
            });
          }
        }
      }

      for (const book of activeClassData.books.slice(0, 5)) {
        const nextUnwatchedCh = book.chapters.find((ch) =>
          ch.lectures.some((l) => !l.completed),
        );
        if (nextUnwatchedCh && recommendations.length < 3) {
          const lec = nextUnwatchedCh.lectures[0];
          if (lec && !recommendations.some((r) => r.lectureId === lec.id)) {
            recommendations.push({
              priority:
                nextUnwatchedCh.number === 1
                  ? 'Start Here'
                  : 'Recommended Next',
              reason: `Watch Chapter ${nextUnwatchedCh.number} (${nextUnwatchedCh.title}) before attempting its AI Quiz.`,
              bookName: book.name,
              chapterTitle: `Ch ${nextUnwatchedCh.number}: ${nextUnwatchedCh.title}`,
              lectureId: lec.id,
            });
          }
        }
      }
    }

    return {
      activeClassName: activeClassData?.name || targetClass,
      classes: hierarchy,
      recommendations,
    };
  }

  async getLecturesByChapter(chapterId: string): Promise<any> {
    if (!Types.ObjectId.isValid(chapterId)) {
      throw new BadRequestException('Invalid chapter ID.');
    }
    const lectures = await this.lectureModel
      .find({ chapterId: new Types.ObjectId(chapterId), isPublished: true })
      .sort({ createdAt: 1 })
      .lean();

    return {
      lectures: lectures.map((lec) => ({
        ...lec,
        id: lec._id.toString(),
        hasVideoLink: Boolean(
          lec.youtubeUrl || lec.videoUrl || lec.playlistUrl,
        ),
      })),
    };
  }

  async getAdminLectures(filters: {
    classId?: string;
    subjectId?: string;
    chapterId?: string;
  }) {
    const query: any = {};
    if (filters.classId && Types.ObjectId.isValid(filters.classId)) {
      query.classId = new Types.ObjectId(filters.classId);
    }
    if (filters.subjectId && Types.ObjectId.isValid(filters.subjectId)) {
      query.subjectId = new Types.ObjectId(filters.subjectId);
    }
    if (filters.chapterId && Types.ObjectId.isValid(filters.chapterId)) {
      query.chapterId = new Types.ObjectId(filters.chapterId);
    }

    const lectures = await this.lectureModel
      .find(query)
      .populate('classId', 'name')
      .populate('subjectId', 'name')
      .populate('chapterId', 'number title')
      .sort({ createdAt: -1 })
      .lean();

    return {
      lectures: lectures.map((lec: any) => ({
        id: lec._id.toString(),
        title: lec.title,
        description: lec.description || '',
        youtubeUrl: lec.youtubeUrl || '',
        videoUrl: lec.videoUrl || '',
        cloudinaryPublicId: lec.cloudinaryPublicId || '',
        videoSource: lec.videoSource || 'YOUTUBE',
        playlistUrl: lec.playlistUrl || '',
        thumbnailUrl: lec.thumbnailUrl || '',
        duration: lec.duration || '25:00',
        instructor: lec.instructor || 'PaperPilot Faculty',
        topic: lec.topic || '',
        notes: lec.notes || '',
        isPublished: Boolean(lec.isPublished),
        classId: lec.classId?._id?.toString() || lec.classId?.toString() || '',
        className: lec.classId?.name || '',
        subjectId:
          lec.subjectId?._id?.toString() || lec.subjectId?.toString() || '',
        subjectName: lec.subjectId?.name || '',
        chapterId:
          lec.chapterId?._id?.toString() || lec.chapterId?.toString() || '',
        chapterNumber: lec.chapterId?.number || 0,
        chapterTitle: lec.chapterId?.title || '',
        hasVideoLink: Boolean(
          lec.youtubeUrl || lec.videoUrl || lec.playlistUrl,
        ),
        createdAt: lec.createdAt,
      })),
    };
  }

  async createAdminLecture(body: any): Promise<any> {
    if (!body?.title?.trim()) {
      throw new BadRequestException('Lecture title is required.');
    }
    if (
      !Types.ObjectId.isValid(body.classId) ||
      !Types.ObjectId.isValid(body.subjectId) ||
      !Types.ObjectId.isValid(body.chapterId)
    ) {
      throw new BadRequestException(
        'Valid classId, subjectId, and chapterId are required.',
      );
    }

    const rawUrl = (body.videoUrl || body.youtubeUrl || '').trim();
    const isYouTube = /youtube\.com|youtu\.be/i.test(rawUrl);
    const videoSource =
      body.videoSource ||
      (body.cloudinaryPublicId ? 'UPLOAD' : isYouTube ? 'YOUTUBE' : 'URL');

    const created = await this.lectureModel.create({
      title: body.title.trim(),
      description: (body.description || '').trim(),
      youtubeUrl: isYouTube ? rawUrl : (body.youtubeUrl || '').trim(),
      videoUrl: !isYouTube ? rawUrl : (body.videoUrl || '').trim(),
      cloudinaryPublicId: (body.cloudinaryPublicId || '').trim(),
      videoSource,
      playlistUrl: (body.playlistUrl || '').trim(),
      thumbnailUrl: (body.thumbnailUrl || '').trim(),
      duration: (body.duration || '25:00').trim(),
      instructor: (body.instructor || 'PaperPilot Faculty').trim(),
      classId: new Types.ObjectId(body.classId),
      subjectId: new Types.ObjectId(body.subjectId),
      chapterId: new Types.ObjectId(body.chapterId),
      topic: (body.topic || '').trim(),
      notes: (body.notes || '').trim(),
      isPublished: body.isPublished !== undefined ? Boolean(body.isPublished) : true,
    });

    return { ok: true, lecture: created };
  }

  async updateAdminLecture(lectureId: string, body: any): Promise<any> {
    if (!Types.ObjectId.isValid(lectureId)) {
      throw new BadRequestException('Invalid lecture ID.');
    }

    const update: any = {};
    if (body.title !== undefined) update.title = String(body.title).trim();
    if (body.description !== undefined)
      update.description = String(body.description).trim();
    if (body.youtubeUrl !== undefined)
      update.youtubeUrl = String(body.youtubeUrl).trim();
    if (body.videoUrl !== undefined)
      update.videoUrl = String(body.videoUrl).trim();
    if (body.cloudinaryPublicId !== undefined)
      update.cloudinaryPublicId = String(body.cloudinaryPublicId).trim();
    if (body.videoSource !== undefined) update.videoSource = body.videoSource;
    if (body.playlistUrl !== undefined)
      update.playlistUrl = String(body.playlistUrl).trim();
    if (body.thumbnailUrl !== undefined)
      update.thumbnailUrl = String(body.thumbnailUrl).trim();
    if (body.duration !== undefined)
      update.duration = String(body.duration).trim();
    if (body.instructor !== undefined)
      update.instructor = String(body.instructor).trim();
    if (body.topic !== undefined) update.topic = String(body.topic).trim();
    if (body.notes !== undefined) update.notes = String(body.notes).trim();
    if (body.isPublished !== undefined)
      update.isPublished = Boolean(body.isPublished);
    if (body.classId && Types.ObjectId.isValid(body.classId))
      update.classId = new Types.ObjectId(body.classId);
    if (body.subjectId && Types.ObjectId.isValid(body.subjectId))
      update.subjectId = new Types.ObjectId(body.subjectId);
    if (body.chapterId && Types.ObjectId.isValid(body.chapterId))
      update.chapterId = new Types.ObjectId(body.chapterId);

    const updated = await this.lectureModel.findByIdAndUpdate(
      lectureId,
      update,
      { new: true },
    );
    if (!updated) throw new NotFoundException('Lecture not found.');
    return { ok: true, lecture: updated };
  }

  async deleteAdminLecture(lectureId: string): Promise<any> {
    if (!Types.ObjectId.isValid(lectureId)) {
      throw new BadRequestException('Invalid lecture ID.');
    }
    const deleted = await this.lectureModel.findByIdAndDelete(lectureId);
    if (!deleted) throw new NotFoundException('Lecture not found.');
    await this.progressModel.deleteMany({ lectureId: deleted._id });
    return { ok: true, message: 'Lecture deleted successfully.' };
  }

  async identifyImportantChapterTopics(body: {
    className: string;
    subjectName: string;
    chapterTitle: string;
    chapterId?: string;
  }) {
    const prompt = `For Pakistani Board Exams (${body.className} - ${body.subjectName}), analyze "${body.chapterTitle}".
Identify the 5 most important exam topics, likely short questions, and likely long/numerical questions for board preparation.
Return STRICT JSON:
{
  "importantTopics": ["Topic 1", "Topic 2", "Topic 3", "Topic 4", "Topic 5"],
  "likelyQuestions": ["Important Question 1", "Important Question 2", "Important Question 3"],
  "examTip": "2-sentence board preparation advice for this chapter"
}`;

    const aiRes = await this.gemini.generate({ prompt, expectJson: true });

    if (body.chapterId && Types.ObjectId.isValid(body.chapterId)) {
      await this.chapterModel.findByIdAndUpdate(body.chapterId, {
        ...(Array.isArray(aiRes?.importantTopics)
          ? { importantTopics: aiRes.importantTopics }
          : {}),
      });
    }

    return aiRes;
  }

  async updateProgress(
    userId: string,
    lectureId: string,
    body: { progressPercent?: number; completed?: boolean },
  ) {
    if (!Types.ObjectId.isValid(lectureId)) {
      throw new NotFoundException('Lecture not found.');
    }
    const lecture = await this.lectureModel.findById(lectureId);
    if (!lecture) throw new NotFoundException('Lecture not found.');

    const completed = Boolean(body.completed);
    const progressPercent = completed
      ? 100
      : Math.max(0, Math.min(100, Number(body.progressPercent || 50)));

    const saved = await this.progressModel.findOneAndUpdate(
      { userId, lectureId },
      { progressPercent, completed, lastWatchedAt: new Date() },
      { new: true, upsert: true },
    );

    return { ok: true, progress: saved };
  }

  async updateLectureLinks(lectureId: string, body: any) {
    const updated = await this.lectureModel.findByIdAndUpdate(
      lectureId,
      {
        ...(body.youtubeUrl !== undefined
          ? { youtubeUrl: body.youtubeUrl.trim() }
          : {}),
        ...(body.videoUrl !== undefined
          ? { videoUrl: body.videoUrl.trim() }
          : {}),
        ...(body.playlistUrl !== undefined
          ? { playlistUrl: body.playlistUrl.trim() }
          : {}),
      },
      { new: true },
    );
    if (!updated) throw new NotFoundException('Lecture not found.');
    return { ok: true, lecture: updated };
  }
}