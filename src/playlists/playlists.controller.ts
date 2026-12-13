import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard, Roles, RolesGuard } from '../auth/guards';
import { PlaylistsService } from './playlists.service';

@Controller('playlists')
export class PlaylistsController {
  constructor(private readonly playlistsService: PlaylistsService) {}

  @UseGuards(JwtAuthGuard)
  @Get('meta')
  getMeta(): Promise<any> {
    return this.playlistsService.getMeta();
  }

  @UseGuards(JwtAuthGuard)
  @Get()
  getStudentPlaylists(
    @Req() req: any,
    @Query('className') className?: string,
    @Query('subjectName') subjectName?: string,
  ): Promise<any> {
    return this.playlistsService.getStudentPlaylists(
      req?.user?.id,
      className,
      subjectName,
    );
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Get('admin')
  getAdminPlaylists(): Promise<any> {
    return this.playlistsService.getAdminPlaylists();
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Post('admin')
  createPlaylist(@Body() body: any): Promise<any> {
    return this.playlistsService.createPlaylist(body);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Put('admin/:id')
  updatePlaylist(@Param('id') id: string, @Body() body: any): Promise<any> {
    return this.playlistsService.updatePlaylist(id, body);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Delete('admin/:id')
  deletePlaylist(@Param('id') id: string): Promise<any> {
    return this.playlistsService.deletePlaylist(id);
  }
}