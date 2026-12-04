import { BadRequestException, Body, Controller, Delete, Get, Headers, Param, Patch, Post, Put, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { SitePagesService } from './site-pages.service.js';
import { CurrentUser, PlatformOnly, Public, RequirePlatformPermission, DealerScope } from '../common/decorators.js';
import { scopeOf } from '../common/dealer-scope.js';
import type { AuthUser } from '../common/auth.types.js';

/** Platform Admin › Pages & Site Content */
@Controller('platform/pages')
@PlatformOnly()
@RequirePlatformPermission('pages_content')
export class SitePagesController {
  constructor(private readonly pages: SitePagesService) {}

  /** ?tenantId=<dealership> (its pages + pages for every dealership) | all (only pages for every dealership) */
  @Get()
  @DealerScope({ from: 'query', key: 'tenantId' })
  list(@Query() q: { tenantId?: string; q?: string }, @CurrentUser() u: AuthUser) {
    return this.pages.list(q, scopeOf(u));
  }

  @Post()
  @DealerScope({ from: 'body', key: 'tenantId', required: true })
  create(@Body() b: Record<string, unknown>, @CurrentUser() u: AuthUser) {
    return this.pages.create(b, u);
  }

  /** pictures used in sections */
  @Post('media')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: 16 * 1024 * 1024 } }))
  media(@UploadedFile() file: { buffer: Buffer; originalname: string; size: number } | undefined, @CurrentUser() u: AuthUser) {
    if (!file) throw new BadRequestException('No file');
    return this.pages.saveImage(file, u);
  }

  /** Header menu: ?scope=<dealership id> | all */
  @Get('menu')
  @DealerScope({ from: 'query', key: 'scope' })
  menu(@Query('scope') scope: string) {
    return this.pages.getMenu(scope);
  }

  /** { scope, items: [{ id, type: page | group | link, slug?, url?, label, hidden, children? }] } */
  @Put('menu')
  @DealerScope({ from: 'body', key: 'scope', required: true })
  saveMenu(@Body() b: Record<string, unknown>, @CurrentUser() u: AuthUser) {
    return this.pages.saveMenu(b, u);
  }

  /** Footer: ?scope=<dealership id> | all */
  @Get('footer')
  @DealerScope({ from: 'query', key: 'scope' })
  footer(@Query('scope') scope: string) {
    return this.pages.getFooter(scope);
  }

  /** { scope, columns: [{ id, heading, hidden, links: [{ id, type: page | default | link, slug?, key?, url?, label, newTab }] }] } */
  @Put('footer')
  @DealerScope({ from: 'body', key: 'scope', required: true })
  saveFooter(@Body() b: Record<string, unknown>, @CurrentUser() u: AuthUser) {
    return this.pages.saveFooter(b, u);
  }

  /** a dealership goes back to the footer for every dealership; "all" goes back to the designs' own footer links */
  @Delete('footer')
  @DealerScope({ from: 'query', key: 'scope', required: true })
  resetFooter(@Query('scope') scope: string, @CurrentUser() u: AuthUser) {
    return this.pages.resetFooter(scope, u);
  }

  /** a dealership goes back to the menu for every dealership; "all" goes back to the automatic menu */
  @Delete('menu')
  @DealerScope({ from: 'query', key: 'scope', required: true })
  resetMenu(@Query('scope') scope: string, @CurrentUser() u: AuthUser) {
    return this.pages.resetMenu(scope, u);
  }

  @Get(':id')
  @DealerScope({ from: 'param', key: 'id', entity: 'sitePage' })
  get(@Param('id') id: string) {
    return this.pages.get(id);
  }

  /** { title, slug, tenantId, sections, seo, showInNav, navLabel, navOrder } — saves the working copy */
  @Patch(':id')
  // the page, and the dealership it is moved to (null = every dealership)
  @DealerScope({ from: 'param', key: 'id', entity: 'sitePage' }, { from: 'body', key: 'tenantId' })
  update(@Param('id') id: string, @Body() b: Record<string, unknown>, @CurrentUser() u: AuthUser) {
    return this.pages.update(id, b, u);
  }

  @Post(':id/publish')
  @DealerScope({ from: 'param', key: 'id', entity: 'sitePage' })
  publish(@Param('id') id: string, @CurrentUser() u: AuthUser) {
    return this.pages.publish(id, u);
  }

  @Post(':id/unpublish')
  @DealerScope({ from: 'param', key: 'id', entity: 'sitePage' })
  unpublish(@Param('id') id: string, @CurrentUser() u: AuthUser) {
    return this.pages.unpublish(id, u);
  }

  @Post(':id/discard')
  @DealerScope({ from: 'param', key: 'id', entity: 'sitePage' })
  discard(@Param('id') id: string, @CurrentUser() u: AuthUser) {
    return this.pages.discard(id, u);
  }

  @Post(':id/duplicate')
  // a shared page may be copied, but only into one of the login's dealerships
  @DealerScope({ from: 'param', key: 'id', entity: 'sitePage', globalOk: true }, { from: 'body', key: 'tenantId', required: true })
  duplicate(@Param('id') id: string, @Body() b: Record<string, unknown>, @CurrentUser() u: AuthUser) {
    return this.pages.duplicate(id, b, u);
  }

  /** a link that shows the unpublished working copy on a dealership's website (3 hours) */
  @Post(':id/preview-token')
  @DealerScope({ from: 'param', key: 'id', entity: 'sitePage', globalOk: true })
  previewToken(@Param('id') id: string) {
    return this.pages.previewToken(id);
  }

  @Delete(':id')
  @DealerScope({ from: 'param', key: 'id', entity: 'sitePage' })
  remove(@Param('id') id: string, @CurrentUser() u: AuthUser) {
    return this.pages.remove(id, u);
  }
}

/** The dealer websites (frontend) ask for a custom page by its address. */
@Controller('public/pages')
@Public()
export class PublicPagesController {
  constructor(private readonly pages: SitePagesService) {}

  @Get(':slug')
  page(@Param('slug') slug: string, @Query('host') host: string, @Headers('x-site-host') h: string, @Query('preview') preview?: string) {
    return this.pages.publicPage(host || h || '', slug, preview);
  }
}
