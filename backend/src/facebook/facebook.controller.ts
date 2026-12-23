import { BadRequestException, Body, Controller, Delete, Get, Param, Post, Put, Query, Res, StreamableFile, UploadedFiles, UseGuards, UseInterceptors } from '@nestjs/common';
import { AnyFilesInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { extname } from 'path';
import { FacebookService, FB_TMP, fbUploadName } from './facebook.service.js';
import { CurrentUser, Perms, TenantId, RequirePlatformPermission } from '../common/decorators.js';
import type { AuthUser } from '../common/auth.types.js';
import { FbRateLimit, FbRateLimitGuard } from './fb-rate-limit.js';
import {
  FrameQueryDto, GenerateBulkDto, GenerateDto, ManualListingDto, MpSettingsDto, PostDto, ProxyDto, PublishDto, QuickConfigDto,
  RefreshListingsDto, RefreshQueryDto, RemoveListingDto, ReportListingDto, SaveCopyDto, StateQueryDto, TargetsDto, UpdateListingDto, ViewInputDto, ViewNavDto,
} from './facebook.dto.js';

type Upload = { path: string; originalname: string; fieldname: string; mimetype: string };
type Res = { setHeader(name: string, value: string): void; status(code: number): void };

/** Page posts: photos only (no videos), at most 20 files of 15 MB */
const PHOTO_EXT = /^\.(jpe?g|png|gif|webp|heic|heif)$/i;
const PHOTO_MIME = /^image\/(jpeg|pjpeg|png|gif|webp|heic|heif)$/i;
export const FB_UPLOAD_MAX_MB = 15;
export const FB_UPLOAD_MAX_FILES = 20;

/**
 * Dealership Portal › FB Poster (the old fb-poster app, now inside the platform).
 * Every dealer user has their own Facebook login, running in a browser on the server.
 */
@Controller('dealer/facebook')
@Perms('inventory')
// Platform Admin team members in support mode: "Facebook & Proxies" or "Dealerships & Tenants"
@RequirePlatformPermission('facebook_admin', 'tenants_manage')
@UseGuards(FbRateLimitGuard)
export class FacebookController {
  constructor(private readonly fb: FacebookService) {}

  // ───────── connection & live browser view ─────────

  /**
   * status, activity log (lines after ?log=<last seq seen>, at most 150), posting progress, connected account.
   * ?peek=1 or ?log=-1: status only, no log lines (the activity bar and the Post popup).
   */
  @Get('state')
  state(@TenantId() t: string, @CurrentUser() u: AuthUser, @Query() q: StateQueryDto) {
    // peek=1: the progress bar on every portal page — it must not keep an unused Facebook browser awake
    const n = Number(q.log);
    const after = q.log === undefined || q.log === '' || !Number.isFinite(n) ? 0 : Math.max(-1, Math.min(Math.trunc(n), Number.MAX_SAFE_INTEGER));
    return this.fb.state(t, u, after, q.peek === '1');
  }

  /**
   * Safety status alone: { cooldownUntil, cooldownReason, nextRunAt, queuePosition, totalQueued, marketplaceUsedToday,
   * marketplaceLimit (5), pagePostsUsedToday, pageLimit (5), … } — also part of GET state as `safety`.
   */
  @Get('status')
  status(@TenantId() t: string, @CurrentUser() u: AuthUser) {
    return this.fb.status(t, u);
  }

  /** "I've resolved it — Resume posting": lifts the safety pause (refused while Facebook still shows the problem) */
  @Post('resume')
  resume(@TenantId() t: string, @CurrentUser() u: AuthUser) {
    return this.fb.resume(t, u);
  }

  @Post('connect')
  @FbRateLimit(6, 60)
  connect(@TenantId() t: string, @CurrentUser() u: AuthUser) {
    return this.fb.connect(t, u);
  }

  /** close the browser (the login stays saved) */
  @Post('disconnect')
  disconnect(@TenantId() t: string, @CurrentUser() u: AuthUser) {
    return this.fb.disconnect(t, u);
  }

  @Post('switch-account')
  @FbRateLimit(6, 60)
  switchAccount(@TenantId() t: string, @CurrentUser() u: AuthUser) {
    return this.fb.switchAccount(t, u);
  }

  /** log out and delete the saved login from the server */
  @Post('forget')
  forget(@TenantId() t: string, @CurrentUser() u: AuthUser) {
    return this.fb.forget(t, u);
  }

  @Put('proxy')
  @FbRateLimit(10, 60)
  proxy(@TenantId() t: string, @CurrentUser() u: AuthUser, @Body() b: ProxyDto) {
    return this.fb.setProxy(t, u, String(b.proxy || ''));
  }

  @Post('view/start')
  viewStart(@TenantId() t: string, @CurrentUser() u: AuthUser) {
    return this.fb.viewStart(t, u);
  }

  @Post('view/stop')
  viewStop(@TenantId() t: string, @CurrentUser() u: AuthUser) {
    return this.fb.viewStop(t, u);
  }

  /** next screen picture after ?after=<seq> (waits up to 8 s; 204 = nothing new) */
  @Get('view/frame')
  async frame(@TenantId() t: string, @CurrentUser() u: AuthUser, @Query() q: FrameQueryDto, @Res({ passthrough: true }) res: Res) {
    const f = await this.fb.frame(t, u, Number(q.after) || 0);
    res.setHeader('Cache-Control', 'no-store');
    if (!f) {
      res.status(204);
      return undefined;
    }
    res.setHeader('X-Frame-Seq', String(f.seq));
    return new StreamableFile(f.data, { type: 'image/jpeg' });
  }

  /** { type: click|move|wheel|key|text, x, y, dx, dy, key, ctrl, shift, alt, text } */
  @Post('view/input')
  input(@TenantId() t: string, @CurrentUser() u: AuthUser, @Body() b: ViewInputDto) {
    return this.fb.input(t, u, { ...b });
  }

  /** { action: back|forward|reload|home|url, url? } */
  @Post('view/nav')
  nav(@TenantId() t: string, @CurrentUser() u: AuthUser, @Body() b: ViewNavDto) {
    return this.fb.nav(t, u, String(b.action || 'home'), b.url);
  }

  /** problem screenshots mentioned in the activity log */
  @Get('debug/:file')
  async debug(@TenantId() t: string, @CurrentUser() u: AuthUser, @Param('file') file: string) {
    return new StreamableFile(await this.fb.debugFile(t, u, file), { type: 'image/png', disposition: 'inline' });
  }

  // ───────── posting (your profile and your Pages) ─────────

  /** read your Pages from Facebook (saved with the account) */
  @Post('pages/load')
  @FbRateLimit(6, 60)
  loadPages(@TenantId() t: string, @CurrentUser() u: AuthUser) {
    return this.fb.loadPages(t, u);
  }

  /** save the Pages list (a Page link added or removed by hand): { pages } */
  @Put('targets')
  targets(@TenantId() t: string, @CurrentUser() u: AuthUser, @Body() b: TargetsDto) {
    return this.fb.saveTargets(t, u, { pages: b.pages });
  }

  /** start the Facebook browser with the saved login in the background (the popup / FB Poster calls it on open) */
  @Post('warm')
  @FbRateLimit(12, 60)
  warm(@TenantId() t: string, @CurrentUser() u: AuthUser) {
    return this.fb.warm(t, u);
  }

  @Get('quick-config')
  getQuickConfig(@TenantId() t: string, @CurrentUser() u: AuthUser) {
    return this.fb.getQuickConfig(t, u);
  }

  @Put('quick-config')
  saveQuickConfig(@TenantId() t: string, @CurrentUser() u: AuthUser, @Body() b: QuickConfigDto) {
    return this.fb.saveQuickConfig(t, u, { ...b });
  }

  /** multipart: media files + caption, hashtags, order, profile (1/0), pages ([{url,name}]) */
  @Post('post')
  @FbRateLimit(10, 60)
  @UseInterceptors(
    AnyFilesInterceptor({
      storage: diskStorage({ destination: FB_TMP, filename: (_req: unknown, file: Upload, cb: (e: Error | null, name: string) => void) => cb(null, fbUploadName(file.originalname)) }),
      limits: { fileSize: FB_UPLOAD_MAX_MB * 1024 * 1024, files: FB_UPLOAD_MAX_FILES, fields: 40, fieldSize: 512 * 1024, parts: 80 },
      fileFilter: (_req: unknown, file: Upload, cb: (e: Error | null, ok: boolean) => void) => {
        // both must look like a photo: an image type AND a photo file extension
        const ok = file.fieldname === 'media' && PHOTO_MIME.test(file.mimetype) && PHOTO_EXT.test(extname(file.originalname));
        cb(ok ? null : new BadRequestException(`Unsupported file: ${file.originalname}. Only photos can be posted (JPG, PNG, WEBP, GIF or HEIC, up to ${FB_UPLOAD_MAX_MB} MB each).`), ok);
      },
    }),
  )
  post(@TenantId() t: string, @CurrentUser() u: AuthUser, @Body() b: PostDto, @UploadedFiles() files: Upload[] | undefined) {
    return this.fb.post(t, u, { ...b } as Record<string, string>, files || []);
  }

  @Post('stop')
  stop(@TenantId() t: string, @CurrentUser() u: AuthUser) {
    return this.fb.stopPosting(t, u);
  }

  @Get('history')
  history(@TenantId() t: string, @CurrentUser() u: AuthUser) {
    return this.fb.history(t, u);
  }

  // ───────── Marketplace ─────────

  @Get('mp/settings')
  mpSettings(@TenantId() t: string, @CurrentUser() u: AuthUser) {
    return this.fb.getSettings(t, u);
  }

  @Put('mp/settings')
  mpSaveSettings(@TenantId() t: string, @CurrentUser() u: AuthUser, @Body() b: MpSettingsDto) {
    return this.fb.saveSettings(t, u, { ...b });
  }

  /** inventory vehicles with their Marketplace listing */
  @Get('mp/vehicles')
  mpVehicles(@TenantId() t: string, @CurrentUser() u: AuthUser) {
    return this.fb.mpVehicles(t, u);
  }

  /** listing text & Facebook-only fields: { title, description, hashtags, fbCondition, cleanTitle } */
  @Put('mp/vehicles/:id')
  mpSaveCopy(@TenantId() t: string, @CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: SaveCopyDto) {
    return this.fb.saveCopy(t, u, id, { ...b });
  }

  @Get('mp/vehicles/:id/preview')
  mpPreview(@TenantId() t: string, @CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.fb.preview(t, u, id);
  }

  /** { ai: boolean, save?: false } → template or AI text (save=false: only return it) */
  @Post('mp/vehicles/:id/generate')
  @FbRateLimit(30, 60)
  mpGenerate(@TenantId() t: string, @CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: GenerateDto) {
    return this.fb.generate(t, u, id, !!b.ai, b.save !== false);
  }

  @Post('mp/generate-bulk')
  @FbRateLimit(3, 60)
  mpGenerateBulk(@TenantId() t: string, @CurrentUser() u: AuthUser, @Body() b: GenerateBulkDto) {
    return this.fb.generateBulk(t, u, b.ids, !!b.ai);
  }

  /**
   * { ids } — a VIN for sale at another dealership is a hard block (no override): those vehicles come back in
   * crossDealer[] with that dealership's name and contact, code CROSS_DEALER_ACTIVE_VIN; the others are queued.
   */
  @Post('mp/publish')
  @FbRateLimit(20, 60)
  mpPublish(@TenantId() t: string, @CurrentUser() u: AuthUser, @Body() b: PublishDto) {
    return this.fb.publish(t, u, b.ids);
  }

  @Post('mp/vehicles/:id/update-listing')
  mpUpdate(@TenantId() t: string, @CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: UpdateListingDto) {
    return this.fb.updateListing(t, u, id, b);
  }

  /** { mode: sold | delete } */
  @Post('mp/vehicles/:id/remove')
  mpRemove(@TenantId() t: string, @CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: RemoveListingDto) {
    return this.fb.removeListing(t, u, id, String(b.mode || 'delete'));
  }

  @Post('mp/vehicles/:id/verify')
  mpVerify(@TenantId() t: string, @CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.fb.verifyListing(t, u, id);
  }

  /** { action: set_url | mark_removed | mark_sold | reset, url? } */
  @Post('mp/vehicles/:id/listing')
  mpManual(@TenantId() t: string, @CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: ManualListingDto) {
    return this.fb.manualListing(t, u, id, b);
  }

  // ───────── refresh through Facebook's own buttons (Renew / Renew Again / Delete & Relist / Relist) ─────────

  /** is a check of "Your listings" running, and when was the last one (started by hand in Platform Admin only) */
  @Get('mp/refresh')
  refreshStatus(@TenantId() t: string, @CurrentUser() u: AuthUser) {
    return this.fb.refreshStatus(t, u);
  }

  /** { ids, approved?: [{ id, action }] } — queues the refresh Facebook offers; Delete & Relist / Relist only when approved */
  @Post('mp/refresh')
  @FbRateLimit(30, 60)
  refresh(@TenantId() t: string, @CurrentUser() u: AuthUser, @Body() b: RefreshListingsDto) {
    return this.fb.refreshListings(t, u, b.ids, b.approved);
  }

  /** cancels every refresh that has not started yet, also the ones waiting for a later day */
  @Post('mp/refresh/cancel')
  @FbRateLimit(10, 60)
  cancelRefreshes(@TenantId() t: string, @CurrentUser() u: AuthUser) {
    return this.fb.cancelRefreshes(t, u);
  }

  // ───────── 4-day post refresh (:id = the listing's own id, not the vehicle's) ─────────

  /** posts still on Marketplace whose last check (else post date) is `days` or more ago, oldest first */
  @Get('listings/refresh-candidates')
  refreshCandidates(@TenantId() t: string, @CurrentUser() u: AuthUser, @Query() q: RefreshQueryDto) {
    return this.fb.refreshCandidates(t, u, q.days);
  }

  /** soft delete + (when this login can do it) the queued "delete on Facebook" job */
  @Delete('listings/:id')
  @FbRateLimit(30, 60)
  deleteListing(@TenantId() t: string, @CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.fb.deleteListing(t, u, id);
  }

  /** { reason? } — flags the post for the dealership; nothing is sent to Facebook and the post stays up */
  @Post('listings/:id/report')
  @FbRateLimit(30, 60)
  reportListing(@TenantId() t: string, @CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: ReportListingDto) {
    return this.fb.reportListing(t, u, id, b.reason);
  }

  @Post('mp/stop')
  mpStop(@TenantId() t: string, @CurrentUser() u: AuthUser) {
    return this.fb.mpStop(t, u);
  }
}
