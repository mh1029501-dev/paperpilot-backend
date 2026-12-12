import {
  BadRequestException,
  Body,
  Controller,
  Post,
  Req,
  UploadedFile as UploadedFileDecorator,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { InjectModel } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { Model } from 'mongoose';
import { memoryStorage } from 'multer';
import { v2 as cloudinary } from 'cloudinary';
import { JwtAuthGuard, Roles, RolesGuard } from '../auth/guards';
import { UploadedFile, UploadedFileDocument } from '../schemas/schemas';

const ALLOWED_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
  'video/mp4',
  'video/webm',
  'video/quicktime',
];

@Controller('upload')
export class UploadController {
  constructor(
    private config: ConfigService,
    @InjectModel(UploadedFile.name)
    private fileModel: Model<UploadedFileDocument>,
  ) {
    cloudinary.config({
      cloud_name: this.config.get<string>('CLOUDINARY_CLOUD_NAME'),
      api_key: this.config.get<string>('CLOUDINARY_API_KEY'),
      api_secret: this.config.get<string>('CLOUDINARY_API_SECRET'),
    });
  }

  // Direct browser -> Cloudinary signed upload (avoids Vercel 4.5MB limit for large Book PDFs & Videos)
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Post('cloudinary-signature')
  getCloudinarySignature(
    @Body()
    body: {
      category?: string;
      resourceType?: 'raw' | 'auto' | 'video' | 'image';
    },
  ) {
    const cloudName = this.config.get<string>('CLOUDINARY_CLOUD_NAME');
    const apiKey = this.config.get<string>('CLOUDINARY_API_KEY');
    const apiSecret = this.config.get<string>('CLOUDINARY_API_SECRET');

    if (!cloudName || !apiKey || !apiSecret) {
      throw new BadRequestException(
        'Cloudinary credentials are not configured on the server.',
      );
    }

    const safeCategory = (body?.category || 'books').replace(
      /[^a-zA-Z0-9_-]/g,
      '',
    );
    const folder = `paperpilot/${safeCategory}`;
    const resourceType = body?.resourceType || 'auto';
    const timestamp = Math.round(Date.now() / 1000);

    const signature = cloudinary.utils.api_sign_request(
      { timestamp, folder },
      apiSecret,
    );

    return {
      signature,
      timestamp,
      cloudName,
      apiKey,
      folder,
      resourceType,
    };
  }

  @UseGuards(JwtAuthGuard)
  @Post()
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: 10 * 1024 * 1024 },
    }),
  )
  async uploadFile(@UploadedFileDecorator() file: any, @Req() req: any) {
    if (!file) throw new BadRequestException('No file provided.');
    if (!ALLOWED_TYPES.includes(file.mimetype)) {
      throw new BadRequestException(
        'Only PDF, JPG, PNG, WEBP, MP4, WEBM, and MOV files are allowed.',
      );
    }

    const category = req.body?.category || 'past-paper';
    const resourceType =
      file.mimetype === 'application/pdf'
        ? 'raw'
        : file.mimetype.startsWith('video/')
          ? 'video'
          : 'auto';

    const cloudRes: any = await new Promise((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        {
          folder: `paperpilot/${category}`,
          resource_type: resourceType,
          ...(file.mimetype === 'application/pdf'
            ? { format: 'pdf' }
            : {}),
        },
        (error, result) => {
          if (error) reject(error);
          else resolve(result);
        },
      );
      stream.end(file.buffer);
    });

    const saved = await this.fileModel.create({
      userId: req.user.id,
      url: cloudRes.secure_url,
      publicId: cloudRes.public_id,
      originalName: file.originalname,
      mimeType: file.mimetype,
      sizeBytes: file.size,
      category,
    });

    return {
      file: saved,
      url: cloudRes.secure_url,
      publicId: cloudRes.public_id,
    };
  }
}