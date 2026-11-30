import {createWatchParty} from './watch-party.js?v=release-1.2.8-party.1';
import { createDiscoveryUI, bindArtworkImage, MORE_AUDIO_RECOVERY_ATTEMPTS } from './discover.js?v=release-1.2.22-all-sources-external.1';
import { getRatingsKey, setRatingsKey } from './title-ratings.js?v=release-1.2.16-details.1';
import { diagnosePlaybackFailure } from './playback-errors.js?v=release-1.2.8-party.1';
import { PlaybackAudioCheck } from './playback-lifecycle.js?v=release-1.2.16-details.1';
import { API_ORIGIN, apiUrl, mediaUrl, apiMode, getSessionToken, setSessionToken, clearSessionToken, credentialsMode } from './runtime.js?v=release-1.2.8-party.1';
import { rememberApiKey, loadRememberedApiKey, forgetApiKey } from './vault.js?v=release-1.2.8-party.1';
import { createEncryptedTransfer, decryptEncryptedTransfer, applyTransferredState, transferLookup, transferCodeFromHash, buildTransferLink } from './device-transfer.js?v=release-1.2.8-party.1';
import { listRecent, continueWatchingItems, recordRecent, removeRecentTitle, recentForContext, resumePosition, formatResumeTime } from './history.js?v=release-1.2.8-party.1';
import { getSettings, saveSettings, resetSettings } from './settings.js?v=release-1.2.8-party.1';
import { TraktIntegration, mergeContinueWatching } from './trakt.js?v=release-1.2.16-details.1';
import { rememberSourceSuccess, setAudioFeedback, setSourceBad, clearSourceMemory, noteAudioDecodeFailure, resetNegativeAudioFeedback } from './source-memory.js?v=release-1.2.8-party.1';
import { clearSearchHistory } from './search-history.js?v=release-1.2.8-party.1';
import { hasParentPin, setParentPin, verifyParentPin, getKidProfile, updateKidProfile, resetKidAllowance, grantKidExtension, canStartKidPlayback, consumeKidPlayback, formatKidUsage } from './parental-controls.js?v=release-1.2.8-party.1';
import { getExternalPreferences, saveExternalPreferences, resetExternalPreferences, externalPlaybackLinks, getExternalPending, saveExternalPending, clearExternalPending, parseExternalPosition } from './external-playback.js?v=release-1.2.22-all-sources-external.1';
const $ = id => document.getElementById(id);
resetNegativeAudioFeedback();
let csrf = '', sessionToken = getSessionToken(), playGeneration = 0, active = null, recentRenderTimer, guestMode = false, driveSelected = null, driveRunId = '', drivePollTimer = null, driveConfigured = false, driveOauthUrl = '', torboxStatusCache = null, deferredInstallPrompt = null, stillWatchingTimer = null, stillWatchingDue = false, stillWatchingPromptActive = false, parentPinCallback = null, pendingKidPlayback = null, kidLimitReason = '', fullscreenIntent = false, fullscreenRestoreDeadline = 0, fullscreenExitTimer = null, fullscreenExitControlTimer = null;
let discoveryUI, watchParty=null;
let partyGuestMode=false,partyKidApproved=false,partyExitPromise=null,partyLobbyActive=false;
try{partyGuestMode=!!sessionToken&&sessionStorage.getItem('torbox-party-session')===sessionToken;if(partyGuestMode)guestMode=true;}catch{}
let activeSetupTransferLink='';
let sessionRecovery=null, statusCheckPromise=null, playbackRequestAbort=null;
const INITIAL_MEDIA_TIMEOUT_MS=25000;
let resumeOverlayStartedAt=0,resumeOverlayTimer=null;
let viewer = 'viewer-1';
try { const saved = localStorage.getItem('tw-viewer') || sessionStorage.getItem('tw-viewer'); if (['viewer-1', 'viewer-2'].includes(saved)) viewer = saved; } catch {}
$('viewer').value = viewer;
function kidEnabled(){return !guestMode&&getKidProfile(viewer).enabled===true;}
function applyInterfaceMode(){
  const kid=kidEnabled(),full=!kid&&getSettings().interfaceMode==='full';
  if(kid){for(const id of ['external-dialog','external-return-dialog'])if($(id)?.open)$(id).close();}
  document.body.classList.toggle('mode-full',full);document.body.classList.toggle('mode-simple',!full);document.body.classList.toggle('kid-mode',kid);
  const badge=$('kid-mode-badge');if(badge){badge.hidden=!kid;badge.title=kid?formatKidUsage(getKidProfile(viewer)):'';}
}
applyInterfaceMode();
const trakt = new TraktIntegration({
  getViewer:()=>viewer,
  onChanged:()=>{renderRecent();discoveryUI?.historyChanged();},
  openWatched:row=>discoveryUI?.openHistoryTitle(row)
});
void trakt.init().catch(()=>{});
function setPlaybackHealth(state,detail=''){
  const panel=$('playback-health');if(!panel)return;
  panel.hidden=!getSettings().showPlaybackHealth;$('health-state').textContent=state;$('health-detail').textContent=detail||'';panel.dataset.state=String(state||'').toLowerCase().replace(/[^a-z]+/g,'-');
}
function setHealthSource(context=active){
  const source=context?.playbackContext?.sourceInfo;if(!$('health-source'))return;
  $('health-source').textContent=source?[source.resolution,source.provider,source.videoCodec,(source.audioCodecs||[]).slice(0,2).join('/')].filter(Boolean).join(' · '):'';
  for(const id of ['health-sound-good','health-source-bad'])$(id).disabled=!source;
}
function text(id, value, error = false) { $(id).textContent = value; $(id).classList.toggle('error', error); }
function updateResumeOverlay(title,detail=''){
  const overlay=$('resume-overlay');if(!overlay)return;
  if(title)$('resume-overlay-title').textContent=title;
  if(detail)$('resume-overlay-detail').textContent=detail;
  const elapsed=$('resume-overlay-time');
  if(elapsed&&resumeOverlayStartedAt)elapsed.textContent='Working · '+Math.max(0,Math.floor((Date.now()-resumeOverlayStartedAt)/1000))+'s';
}
function showResumeOverlay(title='Resuming…',detail='Getting your video ready.'){
  const overlay=$('resume-overlay');if(!overlay)return;
  resumeOverlayStartedAt=Date.now();overlay.hidden=false;updateResumeOverlay(title,detail);
  clearInterval(resumeOverlayTimer);resumeOverlayTimer=setInterval(()=>updateResumeOverlay('', ''),1000);
}
function hideResumeOverlay(){
  clearInterval(resumeOverlayTimer);resumeOverlayTimer=null;resumeOverlayStartedAt=0;
  const overlay=$('resume-overlay');if(overlay)overlay.hidden=true;
}
function startupStage(stage,detail=''){
  const controller=globalThis.__torboxStartup;
  if(controller?.stage){controller.stage(stage,detail);return;}
  const primary=$('startup-stage'),secondary=$('startup-detail');
  if(primary)primary.textContent=stage;if(secondary)secondary.textContent=detail;
}
function startupStop(){globalThis.__torboxStartup?.stop?.();}

let externalOffer=null;
function canExternalPlayback(){
  return !!sessionToken&&!guestMode&&!partyGuestMode&&!kidEnabled()&&!watchParty?.isActive()&&!document.body.classList.contains('games-active');
}
function externalAllowedNotice(){text('player-message','External playback is only available to signed-in adult viewers outside watch parties.',true);}
function showExternalOffer(url,context,position,duration){
  if(!canExternalPlayback()||!context?.current)return false;
  // Validate the exact origin and opaque media ticket before creating any launch link.
  try{externalPlaybackLinks(url,API_ORIGIN,position);}catch(error){throw error;}
  const preference=getExternalPreferences().player;
  externalOffer={url,context,position:Math.max(0,Number(position)||0),duration:Math.max(0,Number(duration)||0),viewer};
  $('external-title').textContent=context.title+(context.episodeName?' · '+context.episodeName:'');
  $('external-start-position').textContent='Starting position: '+formatResumeTime(externalOffer.position)+' (player support varies).';
  $('external-player-select').value=['vlc','mpv','default'].includes(preference)?preference:'default';
  $('external-copy-value').hidden=true;$('external-copy-value').value='';$('external-copy-confirm').hidden=true;
  text('external-message','');
  $('external-android-open').hidden=!/Android/i.test(navigator.userAgent||'');
  updateExternalOfferLink();
  if(!$('external-dialog').open)$('external-dialog').showModal();
  return true;
}
function updateExternalOfferLink(){
  if(!externalOffer)return;
  const links=externalPlaybackLinks(externalOffer.url,API_ORIGIN,externalOffer.position,$('external-player-select').value);
  $('external-android-open').href=links.intent;
}
function beginExternalSession(){
  if(!externalOffer||!canExternalPlayback()||viewer!==externalOffer.viewer)return false;
  const row=saveExternalPending({viewer,context:externalOffer.context,position:externalOffer.position,duration:externalOffer.duration,startedAt:Date.now(),hidden:false});
  if(!row)return false;
  // Preserve the known position, but never assume an external player started,
  // advanced, played sound, or completed just because a launch was requested.
  recordRecent(row.context,row.position,row.duration);scheduleRecentRender(true);
  if(active){active.video.pause();if($('player').open)$('player').close();else void stopPlayback();}
  return true;
}
async function prepareExternalPlayback(file,context,{signal}={}){
  if(!canExternalPlayback()||!file?.id||!context?.current)return false;
  const selectedViewer=viewer;
  const same=active?.file?.id===file.id&&active?.playbackContext?.current?.id===context.current.id&&active?.playbackContext?.current?.season===context.current.season&&active?.playbackContext?.current?.episode===context.current.episode;
  const local=recentForContext(context);
  const position=Number.isFinite(context.recoveryPosition)?Math.max(0,context.recoveryPosition):context.forceStartOver?0:same?Math.max(0,active.video.currentTime||0):local?resumePosition(local):null;
  const duration=same&&Number.isFinite(active.video.duration)?active.video.duration:local?.duration||0;
  if(same&&active.mediaUrl)return showExternalOffer(active.mediaUrl,context,position??0,duration);
  const result=await api('/api/playback',{method:'POST',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(22000)]):AbortSignal.timeout(22000),data:{viewer:selectedViewer,videoId:file.id,startOver:false,external:true}});
  if(signal?.aborted||viewer!==selectedViewer||!canExternalPlayback())return false;
  return showExternalOffer(mediaUrl(result.mediaUrl),context,position??Math.max(0,Number(result.progress?.position)||0),duration);
}
function openActiveExternally(){
  const context=active;
  if(!canExternalPlayback()||!context?.mediaUrl||!context?.playbackContext?.current){externalAllowedNotice();return;}
  try{showExternalOffer(context.mediaUrl,context.playbackContext,Number(context.video.currentTime)||0,Number(context.video.duration)||0);}catch(error){text('player-message',error.message,true);}
}
$('external-player-select').addEventListener('change',updateExternalOfferLink);
$('external-android-open').addEventListener('click',event=>{
  if(!beginExternalSession()){event.preventDefault();text('external-message','External playback is no longer available for this viewer.',true);return;}
  text('external-message','If no player opens, copy the link and open it in your video app. Starting position may need to be entered manually.');
});
$('external-copy').addEventListener('click',async()=>{
  if(!externalOffer||!canExternalPlayback()||viewer!==externalOffer.viewer)return;
  const offer=externalOffer;
  const link=externalPlaybackLinks(offer.url,API_ORIGIN,offer.position,$('external-player-select').value).copy;
  try{
    await navigator.clipboard.writeText(link);
    if(externalOffer===offer&&beginExternalSession())text('external-message','Link copied. Open it as a network stream in your video player.');
  }catch{
    if(externalOffer!==offer||!canExternalPlayback())return;
    const input=$('external-copy-value');input.value=link;input.hidden=false;input.focus();input.select();
    text('external-message','Copy this private link, then choose Continue externally before switching to your video player.');$('external-copy-confirm').hidden=false;
  }
});
$('external-copy-confirm').addEventListener('click',()=>{if(beginExternalSession())text('external-message','Open the copied link in your trusted player.');});
$('close-external').addEventListener('click',()=>$('external-dialog').close());
$('external-dialog').addEventListener('close',()=>{
  externalOffer=null;$('external-android-open').removeAttribute('href');$('external-copy-value').value='';$('external-copy-value').hidden=true;$('external-copy-confirm').hidden=true;
});
function markExternalHidden(){
  const row=getExternalPending();if(row&&row.viewer===viewer&&!row.hidden)saveExternalPending({...row,hidden:true});
}
function showExternalReturn(){
  const row=getExternalPending();if(!row?.hidden||row.viewer!==viewer||!canExternalPlayback()||document.visibilityState==='hidden')return;
  if(!getExternalPreferences().returnPrompt){clearExternalPending();return;}
  const dialog=$('external-return-dialog');
  if(dialog.open)return;
  if($('external-dialog').open)$('external-dialog').close();
  $('external-return-title').textContent=row.context.title+(row.context.episodeName?' · '+row.context.episodeName:'');
  $('external-return-known').textContent='Last known position: '+formatResumeTime(row.position);
  $('external-return-position').value=formatResumeTime(row.position);
  text('external-return-message','');dialog.showModal();
}
function resolveExternalReturn(action){
  const row=getExternalPending();
  if(!row||row.viewer!==viewer||!canExternalPlayback()){$('external-return-dialog').close();return;}
  if(action==='position'){
    const position=parseExternalPosition($('external-return-position').value);
    if(position===null||row.duration>0&&position>row.duration){text('external-return-message','Enter a valid position in minutes:seconds or hours:minutes:seconds.',true);return;}
    recordRecent(row.context,position,row.duration);
  }else if(action==='completed')recordRecent(row.context,row.duration||row.position,row.duration,{completed:true});
  clearExternalPending();$('external-return-dialog').close();scheduleRecentRender(true);
}
$('external-return-save').addEventListener('click',()=>resolveExternalReturn('position'));
$('external-return-completed').addEventListener('click',()=>resolveExternalReturn('completed'));
$('external-return-keep').addEventListener('click',()=>resolveExternalReturn('keep'));
$('external-return-later').addEventListener('click',()=>$('external-return-dialog').close());
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')markExternalHidden();else showExternalReturn();});
window.addEventListener('pagehide',markExternalHidden);
window.addEventListener('pageshow',showExternalReturn);

function playerMediaShell(){return $('player-media-shell');}
function playerFullscreenSupported(){return typeof playerMediaShell()?.requestFullscreen==='function';}
function playerPiPSupported(video=active?.video){return !!video&&document.pictureInPictureEnabled===true&&typeof video.requestPictureInPicture==='function';}
function playerIsFullscreen(){const shell=playerMediaShell(),video=active?.video;return document.fullscreenElement===shell||document.fullscreenElement===video;}
function playerIsPiP(context=active){return !!context?.video&&document.pictureInPictureElement===context.video;}
function showFullscreenExitControl(){
  const control=$('fullscreen-exit-overlay');if(!control||document.fullscreenElement!==playerMediaShell())return;
  clearTimeout(fullscreenExitControlTimer);control.hidden=false;
  fullscreenExitControlTimer=setTimeout(()=>{fullscreenExitControlTimer=null;if(control)control.hidden=true;},3200);
}
function hideFullscreenExitControl(){clearTimeout(fullscreenExitControlTimer);fullscreenExitControlTimer=null;const control=$('fullscreen-exit-overlay');if(control)control.hidden=true;}
function closePlayerVersionMenu(){
  const menu=$('player-version-menu'),toggle=$('player-version-toggle');
  if(menu)menu.hidden=true;
  if(toggle)toggle.setAttribute('aria-expanded','false');
}
function updatePlayerVersionActions(){
  const toggle=$('player-version-toggle');
  if(!toggle)return;
  const context=active,video=context?.video;
  // Opening a replacement file returns before its metadata and resume seek
  // settle. Do not let a rapid second switch read that transient zero position.
  toggle.disabled=!context?.playbackContext?.sourceInfo||!context.ready||context.recovering===true
    ||!video||video.readyState<1||video.seeking
    ||!['movie','series'].includes(context?.playbackContext?.current?.type);
  if(toggle.disabled)closePlayerVersionMenu();
  $('player-all-sources').disabled=!context?.playbackContext?.current||context.recovering===true||guestMode||watchParty?.isActive()===true;
  const external=$('player-external');external.hidden=!canExternalPlayback()||!getExternalPreferences().showButton&&!(getExternalPreferences().offerOnFailure&&context?.lastRecoveryReason);external.disabled=!context?.mediaUrl||!context?.playbackContext?.current||context.recovering===true;
}
function updatePlayerModeActions(){
  const fs=$('toggle-fullscreen'),pip=$('toggle-pip'),shell=playerMediaShell(),video=active?.video;
  const playerFullscreen=document.fullscreenElement===shell||document.fullscreenElement===video;
  if(fs){fs.hidden=!playerFullscreenSupported();fs.textContent=playerFullscreen?'Exit full screen':fullscreenIntent?'Return to full screen':'Full screen';}
  if(pip){
    const supported=playerPiPSupported(video);pip.hidden=false;pip.disabled=!supported||!video||video.readyState===0;
    pip.textContent=supported?(document.pictureInPictureElement===video?'Exit picture in picture':'Picture in picture'):'PiP unavailable';
  }
  updatePlayerVersionActions();
}
async function requestPlayerFullscreen({restoring=false}={}){
  const shell=playerMediaShell();if(!shell||!playerFullscreenSupported())return false;
  if(document.fullscreenElement===shell){fullscreenIntent=true;updatePlayerModeActions();return true;}
  try{await shell.requestFullscreen();fullscreenIntent=true;updatePlayerModeActions();return true;}
  catch{
    updatePlayerModeActions();
    if(restoring&&$('player').open)text('player-message','Chrome left full screen after rotation. Tap Full screen to return.');
    return false;
  }
}
function noteOrientationChange(){
  if(!fullscreenIntent||!$('player').open)return;
  fullscreenRestoreDeadline=Date.now()+2500;
  if(document.fullscreenElement===playerMediaShell())showFullscreenExitControl();
  setTimeout(()=>{if(fullscreenIntent&&!document.fullscreenElement&&Date.now()<=fullscreenRestoreDeadline)void requestPlayerFullscreen({restoring:true});},120);
}
async function exitPlayerPresentationModes(){
  fullscreenIntent=false;fullscreenRestoreDeadline=0;clearTimeout(fullscreenExitTimer);fullscreenExitTimer=null;hideFullscreenExitControl();
  try{if(document.pictureInPictureElement)await document.exitPictureInPicture();}catch{}
  try{if(document.fullscreenElement===playerMediaShell())await document.exitFullscreen();}catch{}
  updatePlayerModeActions();
}
function requestParentPin(message,onSuccess){
  if(!hasParentPin()){if(typeof onSuccess==='function')onSuccess();return;}
  parentPinCallback=onSuccess;$('parent-pin-prompt').textContent=message||'Enter the Parent PIN.';
  $('parent-pin-input').value='';text('parent-pin-message','');
  if(!$('parent-pin-dialog').open)$('parent-pin-dialog').showModal();
  setTimeout(()=>$('parent-pin-input').focus(),0);
}
$('close-parent-pin').addEventListener('click',()=>{parentPinCallback=null;$('parent-pin-dialog').close();});
$('parent-pin-form').addEventListener('submit',async event=>{
  event.preventDefault();const button=event.submitter;button.disabled=true;text('parent-pin-message','Checking…');
  try{
    const ok=await verifyParentPin($('parent-pin-input').value);$('parent-pin-input').value='';
    if(!ok){text('parent-pin-message','Incorrect PIN.',true);return;}
    const callback=parentPinCallback;parentPinCallback=null;$('parent-pin-dialog').close();text('parent-pin-message','');
    if(typeof callback==='function')await callback();
  }catch(error){text('parent-pin-message',error.message,true);}
  finally{button.disabled=false;}
});
function formatDriveSize(bytes) { return Number.isFinite(bytes) && bytes > 0 ? (bytes / 1024 ** 3).toFixed(2) + ' GB' : 'size unknown'; }
function formatDriveElapsed(ms) {
  const seconds = Math.max(0, Math.round((ms || 0) / 1000));
  return seconds < 60 ? seconds + 's' : Math.floor(seconds / 60) + 'm ' + String(seconds % 60).padStart(2, '0') + 's';
}
async function openDriveTest(file, context = {}) {
  if (guestMode || !file?.id) return;
  driveSelected = { file, context };
  $('drive-block-download').checked = getSettings().driveWatchOnly;
  $('drive-delete-after').value = String(getSettings().driveDeleteMinutes);
  driveRunId = '';
  $('drive-selected').textContent = [context.title || file.title, context.episodeName || '', formatDriveSize(file.size)].filter(Boolean).join(' · ');
  $('drive-progress').hidden = true; $('drive-ready-actions').hidden = true; $('drive-status').textContent = ''; $('drive-timing').textContent = ''; $('drive-delete-note').textContent = '';
  if (!$('drive-dialog').open) $('drive-dialog').showModal();
  try {
    const config = await api('/api/drive/config');
    driveConfigured = config.configured === true;
    driveOauthUrl = config.oauthUrl || 'https://api.torbox.app/v1/api/integration/oauth/google';
    $('drive-connected-until').textContent = config.expiresAt ? 'Connected until ' + new Date(config.expiresAt).toLocaleTimeString([], {hour:'numeric', minute:'2-digit'}) + '.' : '';
  } catch { driveConfigured = false; driveOauthUrl = 'https://api.torbox.app/v1/api/integration/oauth/google'; $('drive-connected-until').textContent = ''; }
  $('drive-setup').hidden = driveConfigured;
  $('drive-test-controls').hidden = !driveConfigured;
}
function stopDrivePolling() { if (drivePollTimer) clearTimeout(drivePollTimer); drivePollTimer = null; }
function scheduleDrivePoll(delay = 1800) { stopDrivePolling(); drivePollTimer = setTimeout(pollDriveTest, delay); }
function updateDriveStatus(result) {
  const pct = Math.round((Number(result.progress) || 0) * 100);
  $('drive-progress-bar').value = Number(result.progress) || 0;
  const labels = {
    queued: 'Waiting for TorBox to queue the Google Drive transfer…',
    pending: 'TorBox queued the Google Drive transfer…',
    uploading: 'TorBox → Google Drive · ' + pct + '%',
    drive_locating: 'Upload finished · locating the file in Drive…',
    drive_processing: 'Upload finished · Google Drive is processing the video…',
    ready: 'Ready to watch from Google Drive.',
    failed: result.detail || 'Drive transfer failed.',
    deleted: 'The temporary Drive copy was deleted.'
  };
  text('drive-status', labels[result.status] || result.detail || result.status, result.status === 'failed');
  const timing = ['Elapsed ' + formatDriveElapsed(result.elapsedMs)];
  if (Number.isFinite(result.uploadMs)) timing.push('TorBox → Drive ' + formatDriveElapsed(result.uploadMs));
  if (Number.isFinite(result.playbackMs)) timing.push('Playable ' + formatDriveElapsed(result.playbackMs));
  $('drive-timing').textContent = timing.join(' · ');
  if (result.previewUrl) {
    $('drive-open').href = result.previewUrl; $('drive-ready-actions').hidden = false;
    $('drive-delete-note').textContent = (result.downloadRestricted ? 'Viewer download/copy is disabled. ' : '') + (result.deleteAt ? 'Deletion scheduled for ' + new Date(result.deleteAt).toLocaleTimeString([], {hour:'numeric', minute:'2-digit'}) + '. Keep this test open until it deletes; this easy OAuth test is not yet restart-proof.' : '');
  }
  if (result.deleteError) $('drive-delete-note').textContent += ' Cleanup warning: ' + result.deleteError;
}
async function pollDriveTest() {
  if (!driveRunId) return;
  try {
    const result = await api('/api/drive/test/status?id=' + encodeURIComponent(driveRunId));
    updateDriveStatus(result);
    if (['failed', 'deleted'].includes(result.status)) { stopDrivePolling(); return; }
    scheduleDrivePoll(result.status === 'drive_processing' || result.status === 'ready' ? 3000 : 1800);
  } catch (error) {
    text('drive-status', error.message, true);
    if (error.code !== 'DRIVE_AUTH_EXPIRED') scheduleDrivePoll(5000);
  }
}

function recentLabel(item) {
  const episode = item.type === 'series' ? `S${item.season}E${item.episode}${item.episodeName ? ' · ' + item.episodeName : ''}` : 'Movie';
  const time = item.traktPercent > 0 ? 'Trakt resume '+Math.round(item.traktPercent)+'%' : item.position > 0 ? `Resume ${formatResumeTime(item.position)}` : 'Start';
  return `${episode} · ${time}`;
}
function bindRecentLongPress(card,item){
  let longPressed=false,timer=null;
  const cancel=()=>{if(timer)clearTimeout(timer);timer=null;};
  card.addEventListener('pointerdown',event=>{
    if(event.button>0||!getSettings().longPressShortcuts)return;
    cancel();timer=setTimeout(()=>{timer=null;longPressed=true;discoveryUI.openHistoryTitle(item);},550);
  });
  for(const name of ['pointerup','pointercancel','pointerleave'])card.addEventListener(name,cancel);
  card.addEventListener('contextmenu',event=>{
    if(!getSettings().longPressShortcuts)return;
    event.preventDefault();cancel();
    if(!longPressed){longPressed=true;discoveryUI.openHistoryTitle(item);}
  });
  card.addEventListener('click',()=>{
    if(longPressed){longPressed=false;return;}
    discoveryUI.resumeRecent(item);
  });
}
function renderRecent() {
  const settings=getSettings(),rows=mergeContinueWatching(listRecent(),trakt.recentPlayback(),settings.recentLimit), section = $('recent-section'), list = $('recent-list');
  $('recent-heading').textContent='Continue watching';
  section.hidden = !rows.length || $('discover-panel').hidden;
  const fragment = document.createDocumentFragment();
  for (const item of rows) {
    const entry = document.createElement('div'); entry.className = 'recent-entry';
    const card = document.createElement('button'); card.type = 'button'; card.className = 'recent-card';
    card.title=item.type==='series'?'Hold for episode list':'Hold for title details';
    { const img = document.createElement('img'); img.className = 'recent-thumb'; img.alt = ''; bindArtworkImage(img,item.poster,item.id); card.append(img); }
    const copy = document.createElement('span'); copy.className = 'recent-copy';
    const title = document.createElement('strong'); title.className = 'recent-title'; title.textContent = item.title;
    const meta = document.createElement('span'); meta.className = 'recent-meta'; meta.textContent = recentLabel(item); copy.append(title, meta);
    if (item.duration > 0 || item.traktPercent > 0) { const track=document.createElement('span');track.className='recent-progress';const fill=document.createElement('span');fill.style.width=`${item.traktPercent > 0 ? item.traktPercent : Math.min(100,Math.max(0,item.position/item.duration*100))}%`;track.append(fill);copy.append(track); }
    card.append(copy);bindRecentLongPress(card,item);
    if(item.traktPercent > 0){entry.append(card);fragment.append(entry);continue;}
    const remove=document.createElement('button');remove.type='button';remove.className='recent-remove';remove.textContent='×';remove.setAttribute('aria-label',`Remove ${item.title} from Continue Watching`);
    remove.addEventListener('click',event=>{event.stopPropagation();if(confirm(`Remove "${item.title}" from Continue Watching?`)){removeRecentTitle(item);renderRecent();discoveryUI.historyChanged();}});
    if(item.position>0){const start=document.createElement('button');start.type='button';start.className='recent-start-over';start.textContent='Start over';start.addEventListener('click',event=>{event.stopPropagation();discoveryUI.startOverRecent(item);});entry.append(card,remove,start);}else entry.append(card,remove);fragment.append(entry);
  }
  list.replaceChildren(fragment);
  trakt.renderHistory();
}
function scheduleRecentRender(refreshHome=false) { clearTimeout(recentRenderTimer); recentRenderTimer = setTimeout(()=>{renderRecent();if(refreshHome)discoveryUI?.historyChanged();},250); }

function renderTorBoxStatus(result) {
  torboxStatusCache = result ? { ...result, localAt: Date.now() } : null;
  const banner=$('torbox-status-banner'),label=$('torbox-status-text');
  if (!result) { banner.hidden=true; return; }
  if (result.ok && result.official !== 'issue') { banner.hidden=true; label.textContent=''; return; }
  banner.hidden=false;
  banner.classList.toggle('error',!result.ok);
  label.textContent=result.message || (result.ok ? 'TorBox reports a service issue, but its API is reachable.' : 'TorBox is currently unavailable.');
}
async function checkTorBoxStatus(force=false) {
  if (guestMode) return true;
  const ttl=torboxStatusCache?.ok?60000:15000;
  if (!force && torboxStatusCache && Date.now()-torboxStatusCache.localAt < ttl) return torboxStatusCache.ok === true;
  if(statusCheckPromise)return statusCheckPromise;
  const operation=(async()=>{
    try {
      const result=await api('/api/torbox-status');
      renderTorBoxStatus(result);
      return result.ok === true;
    } catch (error) {
      renderTorBoxStatus({ok:false,official:'unknown',message:error.message,localAt:Date.now()});return false;
    }
  })();
  statusCheckPromise=operation;
  try{return await operation;}finally{if(statusCheckPromise===operation)statusCheckPromise=null;}
}
async function ensureTorBoxReady() {
  const ok=await checkTorBoxStatus(false);
  if (!ok) throw new Error(torboxStatusCache?.message || 'TorBox is currently unavailable. Try again after the outage clears.');
  return true;
}
function show(section) { if (section !== 'workspace') discoveryUI?.suspend(); if(section!=='loading')startupStop(); for (const id of ['loading', 'setup-needed', 'login', 'workspace','party-lobby']) $(id).hidden = id !== section; }
async function recoverSession(expiredToken){
  if(guestMode||partyLobbyActive||!expiredToken)return false;
  if(sessionToken&&sessionToken!==expiredToken)return true;
  if(sessionRecovery)return sessionRecovery;
  const operation=(async()=>{
    const key=await loadRememberedApiKey();if(!key||guestMode||partyLobbyActive)return false;
    try{await connectWithKey(key,false);torboxStatusCache=null;return true;}catch{return false;}
  })();
  sessionRecovery=operation;
  try{return await operation;}finally{if(sessionRecovery===operation)sessionRecovery=null;}
}
async function api(path, { method = 'GET', data, signal, keepalive = false, timeoutMs = 22000, restoreSession = true, background = false } = {}) {
  const sentToken=sessionToken;
  const headers = {}; if (data !== undefined) headers['Content-Type'] = 'application/json';
  if (sentToken) headers.Authorization = `Bearer ${sentToken}`;
  if (method !== 'GET') headers['X-CSRF-Token'] = csrf;
  const bounded=signal||AbortSignal.timeout(timeoutMs);
  let response, result;
  try {
    response = await fetch(apiUrl(path), { method, mode: apiMode(), headers, body: data === undefined ? undefined : JSON.stringify(data), credentials: credentialsMode(), cache: 'no-store', signal: bounded, keepalive });
    result = await response.json();
  } catch (error) {
    if(signal?.aborted)throw error;
    const failure=new Error('The connection was interrupted or timed out. Please try again.');failure.code='CONNECTION_UNAVAILABLE';throw failure;
  }
  if (!response.ok) {
    if (['LOGIN_REQUIRED','WATCH_PARTY_ENDED'].includes(result.error) && !background) {
      if(partyGuestMode&&sessionToken===sentToken){void watchParty?.leave({notify:false,notice:result.message||'This watch party has ended.'});const error=new Error(result.message||'This watch party has ended.');error.code=result.error;error.status=response.status;throw error;}
      if(restoreSession&&await recoverSession(sentToken))return api(path,{method,data,signal:bounded,keepalive,restoreSession:false});
      // A delayed response from an old session must never sign out a newer one.
      if(sessionToken===sentToken){clearSessionToken();sessionToken='';csrf='';void stopPlayback();if($('player').open)$('player').close();show('login');}
    }
    const error = new Error(result.message || 'The request failed.'); error.code = result.error; error.status=response.status; throw error;
  }
  return result;
}
async function startupSession(){
  const deadline=Date.now()+65000;
  for(let attempt=0;;attempt++){
    try{return await api('/api/session',{timeoutMs:Math.max(1,deadline-Date.now())});}
    catch(error){
      if(attempt>=2||Date.now()>=deadline||!(error.code==='CONNECTION_UNAVAILABLE'||[502,503,504].includes(error.status)))throw error;
      await new Promise(resolve=>setTimeout(resolve,Math.min(1000*(attempt+1),Math.max(1,deadline-Date.now()))));
    }
  }
}
function guestTokenFromHash() {
  try {
    const match = /^#guest=([A-Za-z0-9_-]{43})$/.exec(location.hash || '');
    return match ? match[1] : '';
  } catch { return ''; }
}
function partyTokenFromHash(){return /^#party=([A-Za-z0-9_-]{43})$/.exec(location.hash||'')?.[1]||'';}
function enterPartyLobby(){
  partyLobbyActive=true;document.body.classList.add('party-invite-mode');
  document.body.classList.remove('sports-active','games-active');$('sports-panel').hidden=true;$('games-panel').hidden=true;
  show('party-lobby');$('party-lobby-leave').textContent=partyGuestMode?'Leave party':'Back to player';
  text('party-lobby-message',partyGuestMode?'The host supplies the TorBox connection for this video.':'Open the invitation to join. Only the host needs a TorBox connection.');
}
function requestPartyAccess(action){
  if(getKidProfile(viewer).enabled&&!partyKidApproved){
    if(!hasParentPin()){text('party-lobby-message','A parent must turn off Kid Mode before joining this party.',true);return;}
    requestParentPin('Enter the Parent PIN to join a watch party.',()=>{partyKidApproved=true;action();});return;
  }
  action();
}
async function adoptPartySession(result){
  if(!result?.partyGuest||!result.guest||!/^[A-Za-z0-9_-]{43}$/.test(result.sessionToken||''))throw new Error('The party did not provide temporary access. Ask the host for a new invitation.');
  if(!partyGuestMode){
    if(sessionToken)sessionStorage.setItem('torbox-party-previous-session',sessionToken);
    else sessionStorage.removeItem('torbox-party-previous-session');
  }
  if(!setSessionToken(result.sessionToken))throw new Error('This browser could not save the temporary party session.');
  sessionStorage.setItem('torbox-party-session',result.sessionToken);
  sessionToken=result.sessionToken;csrf=result.csrf;partyGuestMode=true;enterGuestUi();document.body.classList.add('party-guest-mode');
  enterPartyLobby();
  for(const id of ['title-dialog','source-dialog','quick-actions-dialog','settings-dialog','drive-dialog','external-dialog','external-return-dialog'])if($(id)?.open)$(id).close();
}
async function exitPartySession(notice='You left the watch party.'){
  if(partyExitPromise)return partyExitPromise;
  if(!partyGuestMode)return;
  const operation=(async()=>{
    const expired=sessionToken,expiredCsrf=csrf;partyGuestMode=false;partyLobbyActive=false;partyKidApproved=false;
    let previous='';try{previous=sessionStorage.getItem('torbox-party-previous-session')||'';sessionStorage.removeItem('torbox-party-session');sessionStorage.removeItem('torbox-party-previous-session');}catch{}
    clearSessionToken();sessionToken='';csrf='';
    if(partyTokenFromHash())history.replaceState(null,'',location.pathname+location.search);
    await stopPlayback();if($('player').open)$('player').close();if($('watch-party-dialog').open)$('watch-party-dialog').close();
    leaveGuestUi();document.body.classList.remove('party-guest-mode','party-invite-mode');
    // Revoke the temporary overlay without touching a preserved owner session.
    try{await fetch(apiUrl('/api/logout'),{method:'POST',mode:apiMode(),headers:{'Content-Type':'application/json',Authorization:'Bearer '+expired,'X-CSRF-Token':expiredCsrf},body:'{}',credentials:credentialsMode(),signal:AbortSignal.timeout(5000)});}catch{}
    if(/^[A-Za-z0-9_-]{43}$/.test(previous)){sessionToken=previous;setSessionToken(previous);autoLoginTried=false;await bootstrap();}
    else{autoLoginTried=true;show('login');}
    text('login-message',notice);text('party-lobby-message',notice);
  })();
  partyExitPromise=operation;try{await operation;}finally{if(partyExitPromise===operation)partyExitPromise=null;}
}
async function acceptGuestInvite(token) {
  if (sessionToken && !guestMode) {
    try { sessionStorage.setItem('torbox-owner-session-backup', sessionToken); } catch {}
  }
  const previous = sessionToken;
  sessionToken = ''; csrf = '';
  try {
    const result = await api('/api/guest/accept', { method: 'POST', data: { token } });
    sessionToken = result.sessionToken || '';
    if (!sessionToken || !setSessionToken(sessionToken)) throw new Error('This browser could not save the temporary session.');
    csrf = result.csrf; guestMode = true;
    try { history.replaceState(null, '', location.pathname + location.search); } catch {}
    return result;
  } catch (error) {
    sessionToken = previous;
    if (previous) setSessionToken(previous);
    throw error;
  }
}
function enterGuestUi() {
  guestMode = true;
  document.body.classList.add('guest-mode');
  $('logout').textContent = 'Leave';
}
function leaveGuestUi() {
  guestMode = false;
  document.body.classList.remove('guest-mode');
  $('logout').textContent = 'Sign out';
}
let autoLoginTried = false;
async function connectWithKey(apiKey, remember = false) {
  const previous=sessionToken;
  const result = await api('/api/login', { method: 'POST', data: { apiKey } });
  if(partyGuestMode||sessionToken!==previous)throw new Error('The connection changed while sign-in was in progress.');
  sessionToken = result.sessionToken || '';
  if (!sessionToken || !setSessionToken(sessionToken)) throw new Error('The browser could not save the private session.');
  csrf = result.csrf;
  if (remember) await rememberApiKey(apiKey);
  return result;
}
function clearSetupTransferHash(){try{history.replaceState(null,'',location.pathname+location.search)}catch{}}
async function acceptSetupTransfer(code){
  let existing=false;try{existing=!!(await loadRememberedApiKey())||['torbox-recent-v1','torbox-watchlist-v1','torbox-parental-controls-v1'].some(key=>localStorage.getItem(key)!==null)}catch{}
  if(existing&&!confirm('Replace this device’s current player setup with the transferred setup?')){clearSetupTransferHash();return false;}
  show('loading');startupStage('Transferring this setup…','Decrypting the one-time setup package securely.');
  const lookup=await transferLookup(code),result=await api('/api/setup-transfer?id='+encodeURIComponent(lookup));
  const payload=await decryptEncryptedTransfer(code,result.envelope);
  await connectWithKey(payload.apiKey,true);
  applyTransferredState(payload.state);
  try{const saved=localStorage.getItem('tw-viewer');if(['viewer-1','viewer-2'].includes(saved))viewer=saved;sessionStorage.setItem('tw-viewer',viewer)}catch{}
  $('viewer').value=viewer;clearSetupTransferHash();applyInterfaceMode();startupStage('Setup transferred.','Opening the player…');return true;
}
async function publishSetupTransfer(apiKey){
  const created=await createEncryptedTransfer(apiKey),saved=await api('/api/setup-transfer',{method:'POST',data:{lookup:created.lookup,envelope:created.envelope}});
  activeSetupTransferLink=buildTransferLink(created.code);$('transfer-code').value=created.code;$('transfer-link').value=activeSetupTransferLink;$('transfer-result').hidden=false;
  $('transfer-expiry').textContent='Works once and expires '+new Date(saved.expiresAt).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})+'.';
  $('transfer-key-wrap').hidden=true;$('transfer-api-key').value='';text('transfer-message','Transfer ready. Open the link on the other device.');
}
async function beginSetupTransfer(){
  text('transfer-message','Preparing encrypted transfer…');
  const remembered=await loadRememberedApiKey();
  if(remembered){await publishSetupTransfer(remembered);return;}
  $('transfer-key-wrap').hidden=false;$('transfer-api-key').focus();text('transfer-message','Re-enter your TorBox API key once so the new device can inherit the debrid connection. It will be encrypted before upload.');
}
async function bootstrap() {
  $('startup-retry').hidden=true;
  globalThis.__torboxStartup?.start?.();
  try {
    if(partyTokenFromHash()&&!partyGuestMode){enterPartyLobby();if(!$('watch-party-dialog').open&&!$('parent-pin-dialog').open)watchParty?.open();return;}
    const transferCode=transferCodeFromHash();
    if(transferCode&&!guestMode){try{const imported=await acceptSetupTransfer(transferCode);if(imported)return await bootstrap();}catch(error){clearSetupTransferHash();show('login');text('login-message','Setup transfer failed: '+error.message,true);return;}}
    const invite = guestTokenFromHash();
    if (invite && !guestMode) {
      startupStage('Opening shared access…','Validating the temporary guest link.');
      await acceptGuestInvite(invite); return await bootstrap();
    }
    startupStage('Checking this session…','Connecting to the private player service.');
    const wakeTimer=setTimeout(()=>startupStage('Waking the player service…','The backend sleeps when idle and can take around a minute to restart.'),2500);
    let session;const checkedToken=sessionToken;
    try{session=await startupSession();}
    finally{clearTimeout(wakeTimer);}
    if(checkedToken!==sessionToken&&(partyGuestMode||partyLobbyActive))return;
    if (session.setupRequired) return show('setup-needed');
    if (!session.authenticated) {
      if(partyGuestMode){await exitPartySession('This watch party has ended.');return;}
      clearSessionToken(); sessionToken = ''; csrf = ''; leaveGuestUi();
      if (!autoLoginTried) {
        autoLoginTried = true;
        startupStage('Restoring saved connection…','Checking this device for an encrypted TorBox key.');
        const remembered = await loadRememberedApiKey();
        if(partyGuestMode||partyLobbyActive)return;
        if (remembered) {
          startupStage('Verifying TorBox connection…','Using the encrypted key saved on this device.');
          const previous=sessionToken;
          try { await connectWithKey(remembered, false); return await bootstrap(); }
          catch { if(sessionToken!==previous||partyGuestMode||partyLobbyActive)return;clearSessionToken(); sessionToken = ''; csrf = ''; }
        }
      }
      return show('login');
    }
    csrf = session.csrf;
    startupStage('Session ready.','Opening the player…');
    if(session.partyGuest){
      partyGuestMode=true;guestMode=true;enterGuestUi();document.body.classList.add('party-guest-mode');enterPartyLobby();
      if(!session.partySnapshot){await exitPartySession('The party could not be restored. Ask the host for a new invitation.');return;}
      requestPartyAccess(()=>void watchParty.restore(session.partySnapshot));return;
    }
    show('workspace');
    if (session.guest) {
      enterGuestUi();
      $('recent-section').hidden = true;
      await discoveryUI.activateGuest(session.scope);
      return;
    }
    leaveGuestUi(); renderRecent(); void checkTorBoxStatus(true); await discoveryUI.activate();showExternalReturn();
  } catch (error) {
    if(partyGuestMode&&['WATCH_PARTY_ENDED','LOGIN_REQUIRED','WATCH_PARTY_NOT_FOUND'].includes(error.code)){await exitPartySession(error.message);return;}
    show('loading');
    startupStage('Could not open the player.',error.message);
    startupStop();$('startup-retry').hidden=false;
  }
}
$('startup-retry').addEventListener('click',()=>{show('loading');void bootstrap();});
{const more=$('player-more-versions');more.addEventListener('click',()=>active?.checkMoreVersions?.());}
$('cancel-resume').addEventListener('click',()=>{discoveryUI?.cancelPlayback();void stopPlayback();if($('player').open)$('player').close();});
$('login-form').addEventListener('submit', async event => {
  event.preventDefault(); const button = event.submitter; button.disabled = true; text('login-message', 'Checking TorBox…');
  const apiKey = $('api-key').value,previous=sessionToken; $('api-key').value = '';
  try { await connectWithKey(apiKey, $('remember-key').checked); text('login-message', ''); await bootstrap(); }
  catch (error) { if(sessionToken===previous&&!partyGuestMode&&!partyLobbyActive){clearSessionToken(); sessionToken = ''; csrf = ''; text('login-message', error.message, true);} }
  finally { button.disabled = false; }
});
$('forget-key').addEventListener('click', async () => {
  await forgetApiKey(); $('remember-key').checked = false; text('login-message', 'Saved key removed from this device.');
});
async function performLogout(){
  if(partyGuestMode){await watchParty.leave();return;}
  await stopPlayback();
  try {
    await api('/api/logout', { method: 'POST', data: {} });
    clearSessionToken(); sessionToken = ''; csrf = ''; torboxStatusCache = null;
    if (guestMode) {
      let backup = ''; try { backup = sessionStorage.getItem('torbox-owner-session-backup') || ''; sessionStorage.removeItem('torbox-owner-session-backup'); } catch {}
      leaveGuestUi();
      if (/^[A-Za-z0-9_-]{43}$/.test(backup)) { sessionToken = backup; setSessionToken(backup); return await bootstrap(); }
      autoLoginTried = true; show('login'); text('login-message', 'Temporary access ended.');
      return;
    }
    autoLoginTried = true; show('login');
  } catch (error) { text('login-message', error.message, true); }
}
$('logout').addEventListener('click',()=>{if(kidEnabled()&&hasParentPin())requestParentPin('Enter the Parent PIN to sign out.',performLogout);else performLogout();});
async function switchViewer(next){
  if(!['viewer-1','viewer-2'].includes(next)||next===viewer)return;
  await stopPlayback();if($('player').open)$('player').close();viewer=next;$('viewer').value=viewer;
  try{localStorage.setItem('tw-viewer',viewer);sessionStorage.setItem('tw-viewer',viewer);}catch{}
  applyInterfaceMode();trakt.viewerChanged();renderRecent();discoveryUI?.settingsChanged();
}
$('viewer').addEventListener('change',()=>{
  const target=$('viewer').value;$('viewer').value=viewer;
  const change=()=>switchViewer(target);
  if(kidEnabled()&&hasParentPin())requestParentPin('Enter the Parent PIN to change viewers.',change);else change();
});
function hidePauseCard(){ $('pause-card').hidden=true; }
function updatePauseCard(context=active){
  if(!context||!getSettings().pauseOverlay||!context.video?.paused||context.video.ended||!context.started){hidePauseCard();return;}
  const p=context.playbackContext||{},video=context.video;
  $('pause-title').textContent=p.title||context.file?.title||'Paused';
  $('pause-subtitle').textContent=p.current?.type==='series'
    ? `S${p.current.season}E${p.current.episode}${p.episodeName?' · '+p.episodeName:''}`
    : 'Movie';
  const current=Number.isFinite(video.currentTime)?video.currentTime:0,duration=Number.isFinite(video.duration)?video.duration:0;
  $('pause-time').textContent=duration?`${formatResumeTime(current)} / ${formatResumeTime(duration)} · ${formatResumeTime(Math.max(0,duration-current))} remaining`:`Paused at ${formatResumeTime(current)}`;
  $('pause-card').hidden=false;
}
async function saveProgress(context = active, keepalive = false) {
  if (!context || context.partyGuest || !context.ready || !Number.isFinite(context.video.duration) || !context.video.duration) return;
  const position = Number.isFinite(context.video.currentTime) ? context.video.currentTime : 0, duration = context.video.duration;
  if (context.playbackContext) { recordRecent(context.playbackContext, position, duration); scheduleRecentRender(); }
  if (!context.started) return;
  const seq = ++context.seq;
  try {
    const result = await api('/api/progress', { method: 'PUT', keepalive, background:true, timeoutMs:4000, data: { viewer: context.viewer, videoId: context.file.id, leaseId: context.leaseId, seq, position, duration } });
    if (!result.saved && active === context && !context.recovering) text('player-message', 'Local resume is saved, but the temporary server progress lease was replaced.', true);
  } catch { if (active === context && !context.recovering) text('player-message', 'Playback continues. Resume is saved on this device.', false); }
}
function hideUpNextCard(){
  $('up-next-card').hidden=true;$('play-next-now').disabled=false;$('watch-credits').disabled=false;
}
function abortNextPreparation(context){
  try{context?.nextPrepareAbort?.abort();}catch{}
  if(context){context.nextPrepareAbort=null;context.nextPreparePromise=null;context.nextPrepared=null;}
}
function resetNextEpisodeState(context,{abortPreparation=true,keepWatchCredits=false}={}){
  hideUpNextCard();if(!context)return;
  context.nextPromptActive=false;context.nextCountdownStart=null;context.nextTransitionStarted=false;context.nextEnded=false;
  if(!keepWatchCredits)context.nextWatchCredits=false;
  if(abortPreparation)abortNextPreparation(context);
}
function effectiveCreditsLead(duration,configured){
  const d=Number(duration),lead=Number(configured);
  if(!Number.isFinite(d)||d<=0||!Number.isFinite(lead)||lead<=0)return 0;
  return Math.min(lead,Math.max(5,d*.08));
}
function queuedNext(context){if(watchParty?.isActive())return null;return context?.playbackContext?.queue?.[0]||null;}
function markPlaybackCompleted(context,durationOverride=null){
  if(!context||context.partyGuest||context.completedRecorded||!context.playbackContext)return;
  const duration=Number.isFinite(durationOverride)&&durationOverride>0?durationOverride:Number.isFinite(context.video?.duration)&&context.video.duration>0?context.video.duration:Number(context.video?.currentTime)||0;
  recordRecent(context.playbackContext,duration,duration,{completed:true});context.completedRecorded=true;scheduleRecentRender(true);
}
function renderUpNextCard(context,{ended=false}={}){
  const next=queuedNext(context);if(!next){hideUpNextCard();return false;}
  const settings=getSettings(),delay=settings.autoNextDelaySeconds;
  $('up-next-title').textContent=`Next · S${next.season}E${next.episode} ${next.name||''}`;
  $('play-next-now').disabled=context.nextTransitionStarted===true;
  $('watch-credits').disabled=context.nextTransitionStarted===true;
  $('watch-credits').hidden=ended||!settings.autoNext||context.nextWatchCredits===true;
  if(context.nextTransitionStarted)$('up-next-time').textContent='Opening next episode…';
  else if(ended)$('up-next-time').textContent=settings.autoNext?'Opening next episode…':'Episode finished';
  else if(!settings.autoNext)$('up-next-time').textContent='Credits';
  else if(context.nextWatchCredits)$('up-next-time').textContent='Next episode starts when the credits finish.';
  else{
    const elapsed=Math.max(0,(Number(context.video?.currentTime)||0)-(Number(context.nextCountdownStart)||0));
    const remaining=Math.max(0,Math.ceil(delay-elapsed));
    $('up-next-time').textContent=delay===0?'Starting next episode…':`Playing next in ${remaining}s`;
  }
  $('up-next-card').hidden=false;return true;
}
function verifiedCurrentTorrentHash(context){
  const current=context?.playbackContext?.current,next=queuedNext(context);
  if(context?.partyGuest||!context?.started||context?.recovering||context?.audioFailureHandled||
    !next||current?.type!=='series'||current.id!==next.id||
    !(context.audioConfirmed===true||context.audioCheck?.state==='decoded'))return '';
  const hash=String(context.playbackContext.sourceInfo?.hash||'').toLowerCase();
  return /^[a-f0-9]{40}$/.test(hash)?hash:'';
}
function ensureNextPrepared(context){
  if(!context||!queuedNext(context))return Promise.resolve(null);
  if(context.nextPrepared)return Promise.resolve(context.nextPrepared);
  if(context.nextPreparePromise)return context.nextPreparePromise;
  const controller=new AbortController();context.nextPrepareAbort=controller;
  const promise=discoveryUI.prepareNext(context.playbackContext,{signal:controller.signal,preferredTorrentHash:verifiedCurrentTorrentHash(context)}).then(prepared=>{
    if(prepared&&active===context)context.nextPrepared=prepared;
    return prepared||null;
  }).catch(error=>{
    if(error?.name!=='AbortError'&&error?.name!=='TimeoutError'&&active===context)context.nextPrepareError=error?.message||'';
    return null;
  }).finally(()=>{
    if(context.nextPrepareAbort===controller)context.nextPrepareAbort=null;
    if(context.nextPreparePromise===promise)context.nextPreparePromise=null;
  });
  context.nextPreparePromise=promise;return promise;
}
async function openNextEpisode(context,{fromEnded=false}={}){
  if(active!==context||context.nextTransitionStarted||!queuedNext(context))return false;
  const generation=playGeneration;
  const completionDuration=Number.isFinite(context.video?.duration)&&context.video.duration>0?context.video.duration:null;
  context.nextTransitionStarted=true;renderUpNextCard(context,{ended:fromEnded||context.nextEnded===true});
  text('player-message','Opening next episode…');
  let moved=false;
  try{
    const prepared=context.nextPrepared||await ensureNextPrepared(context);
    if(active!==context||generation!==playGeneration||watchParty?.isActive())return false;
    moved=prepared?await discoveryUI.playPreparedNext(prepared):await discoveryUI.playNext(context.playbackContext);
  }catch{}
  if(moved){markPlaybackCompleted(context,completionDuration);return true;}
  if(active===context&&generation===playGeneration){
    context.nextTransitionStarted=false;renderUpNextCard(context,{ended:fromEnded||context.nextEnded===true});
    text('player-message','Next episode could not be selected automatically.',true);
  }
  return false;
}
function updateNextEpisodePrompt(context){
  if(active!==context||!context.ready||context.nextTransitionStarted||!queuedNext(context))return;
  const video=context.video,duration=Number(video.duration),current=Number(video.currentTime);
  if(!Number.isFinite(duration)||duration<=0||!Number.isFinite(current)||video.ended)return;
  if(getSettings().autoNext&&!context.nextWarmAttempted&&current>=Math.min(30,duration/2)){
    context.nextWarmAttempted=true;void ensureNextPrepared(context);
  }
  if(context.nextWatchCredits)return;
  const lead=effectiveCreditsLead(duration,getSettings().creditsLeadSeconds);
  if(!lead)return;
  const inWindow=duration-current<=lead;
  if(!inWindow){
    if(context.nextPromptActive)resetNextEpisodeState(context,{abortPreparation:true});
    return;
  }
  if(!context.nextPromptActive){
    context.nextPromptActive=true;context.nextCountdownStart=current;
    if(getSettings().autoNext)void ensureNextPrepared(context);
  }
  renderUpNextCard(context);
  if(!getSettings().autoNext)return;
  const delay=getSettings().autoNextDelaySeconds,elapsed=Math.max(0,current-context.nextCountdownStart);
  if(delay===0||elapsed>=delay)void openNextEpisode(context);
}
// Playback wake lock ownership survives overlapping browser events and late promises.
let wakeLock=null,wakeLockEpoch=0,wakeLockRequest=null;
function wantsWakeLock(context){
  if(context!==active||!getSettings().keepAwake||!('wakeLock' in navigator)||!context?.video||context.video.paused||context.video.ended)return false;
  const pip=playerIsPiP(context);
  if(document.visibilityState!=='visible'&&!pip)return false;
  return true;
}
async function releaseWakeLock(){
  wakeLockEpoch++;wakeLockRequest=null;
  const previous=wakeLock;wakeLock=null;
  try{await previous?.release();}catch{}
}
async function acquireWakeLock(context=active){
  if(!wantsWakeLock(context))return false;
  if(wakeLock&&!wakeLock.released)return true;
  if(wakeLockRequest)return wakeLockRequest.promise;
  const request={epoch:wakeLockEpoch,promise:null};wakeLockRequest=request;
  request.promise=(async()=>{
    try{
      const sentinel=await navigator.wakeLock.request('screen');
      if(request.epoch!==wakeLockEpoch||!wantsWakeLock(context)){
        try{await sentinel.release();}catch{}return false;
      }
      if(sentinel.released)return false;
      wakeLock=sentinel;
      sentinel.addEventListener('release',()=>{if(wakeLock===sentinel)wakeLock=null;},{once:true});
      return true;
    }catch{return false;}
    finally{if(wakeLockRequest===request)wakeLockRequest=null;}
  })();
  return request.promise;
}
async function refreshWakeLockForPlayback(context=active){
  if(context&&context!==active)return false;
  if(!wantsWakeLock(context)){await releaseWakeLock();return false;}
  return acquireWakeLock(context);
}
function armSleepTimer(context){
  clearTimeout(context.sleepTimer);context.sleepTimer=null;
  const minutes=getSettings().sleepTimerMinutes;if(!minutes)return;
  context.sleepTimer=setTimeout(()=>{if(active!==context)return;context.video.pause();text('player-message',`Sleep timer · paused after ${minutes} minutes`);},minutes*60000);
}
function clearStillWatchingTimer(clearDue=true){
  if(stillWatchingTimer)clearTimeout(stillWatchingTimer);stillWatchingTimer=null;
  if(clearDue)stillWatchingDue=false;
}
function hideStillWatchingPrompt(){
  stillWatchingPromptActive=false;
  if($('still-watching-card'))$('still-watching-card').hidden=true;
}
function triggerStillWatchingPrompt(){
  const context=active,minutes=getSettings().stillWatchingMinutes;
  if(!context||!minutes){clearStillWatchingTimer();hideStillWatchingPrompt();return;}
  clearStillWatchingTimer();stillWatchingPromptActive=true;
  context.video.pause();
  $('still-watching-card').hidden=false;
  setPlaybackHealth('Still watching?',`Paused after ${minutes} minutes without confirmation.`);
  text('player-message',`Still watching? Playback paused after ${minutes} minutes.`);
}
function armStillWatchingTimer(){
  const minutes=getSettings().stillWatchingMinutes;
  if(!minutes){clearStillWatchingTimer();hideStillWatchingPrompt();return;}
  if(stillWatchingPromptActive)return;
  if(stillWatchingDue){triggerStillWatchingPrompt();return;}
  if(stillWatchingTimer)return;
  stillWatchingTimer=setTimeout(()=>{
    stillWatchingTimer=null;
    if(!active||active.video.paused){stillWatchingDue=true;return;}
    triggerStillWatchingPrompt();
  },minutes*60000);
}
function resetStillWatchingTimer(){
  clearStillWatchingTimer();hideStillWatchingPrompt();
  if(active&&!active.video.paused)armStillWatchingTimer();
}
function updateKidLimitDialog(reason=kidLimitReason){
  const profile=getKidProfile(viewer),titles={time:'Watching time is finished',episodes:'Episode limit reached',movies:'Movie limit reached'};
  $('kid-limit-title').textContent=titles[reason]||'Watching limit reached';
  $('kid-limit-message').textContent='Ask a parent to continue.';
  $('kid-limit-summary').textContent=formatKidUsage(profile);
}
function showKidLimit(block,retry=null){
  kidLimitReason=block?.reason||'limit';pendingKidPlayback=retry;
  updateKidLimitDialog();$('kid-parent-actions').hidden=true;$('kid-limit-pin-form').hidden=true;$('kid-limit-pin').value='';text('kid-limit-pin-message','');
  if(!$('kid-limit-dialog').open)$('kid-limit-dialog').showModal();
  if(active?.video&&!active.video.paused)active.video.pause();
  releaseWakeLock();
}
function tickKidUsage(context,force=false){
  if(!context||context.partyGuest||guestMode||!context.playbackContext)return;
  const now=Date.now(),video=context.video,position=Number.isFinite(video.currentTime)?video.currentTime:0;
  if(!context.kidLastAt){context.kidLastAt=now;context.kidLastPosition=position;return;}
  const wall=Math.max(0,(now-context.kidLastAt)/1000),media=position-context.kidLastPosition,rate=Math.max(.25,Number(video.playbackRate)||1);
  context.kidLastAt=now;context.kidLastPosition=position;
  if((!force&&(video.paused||video.ended))||wall<=0||media<=.05)return;
  if(media>Math.max(15,wall*rate*3+5))return;
  const seconds=Math.min(wall,media/rate*1.15);if(seconds<=.05)return;
  const result=consumeKidPlayback(context.viewer,context.playbackContext,seconds,Number.isFinite(video.duration)?video.duration:0);
  const badge=$('kid-mode-badge');if(badge&&!badge.hidden)badge.title=formatKidUsage(result.profile);
  if(result.timeBlocked&&active===context&&!$('kid-limit-dialog').open)showKidLimit({reason:'time'});
}
async function resumeAfterKidParentAction(){
  updateKidLimitDialog();applyInterfaceMode();
  const retry=pendingKidPlayback;pendingKidPlayback=null;kidLimitReason='';
  if($('kid-limit-dialog').open)$('kid-limit-dialog').close();
  if(retry)return startPlayback(retry.file,retry.playbackContext);
  if(active?.video?.paused){
    const block=canStartKidPlayback(viewer,active.playbackContext);
    if(!block.allowed){showKidLimit(block);return false;}
    active.video.play().catch(()=>text('player-message','Tap play to continue.'));
  }
  return true;
}

async function detachPlayback({preserveVideo=false}={}) {
  const old = active;if(old){tickKidUsage(old,true);trakt.stopped(old);resetNextEpisodeState(old,{abortPreparation:true});} active = null; hidePauseCard();void releaseWakeLock();
  if (!old) {const idle=$('video-slot').querySelector('video');if(idle&&!preserveVideo){idle.removeAttribute('src');idle.load();idle.remove();}return preserveVideo?idle:null;}
  clearInterval(old.timer);clearInterval(old.kidTimer);clearTimeout(old.bufferTimer);clearTimeout(old.sleepTimer);clearTimeout(old.healthyTimer);clearTimeout(old.startupTimer);old.eventAbort?.abort();
  void saveProgress(old, true);old.video.pause();
  if(!preserveVideo){old.video.removeAttribute('src');old.video.load();old.video.remove();}
  return preserveVideo?(old.video||$('video-slot').querySelector('video')):null;
}
async function stopPlayback() { if(watchParty)void watchParty.leave({quiet:true}); const generation=++playGeneration,context=active; playbackRequestAbort?.abort(); abortNextPreparation(context); context?.eventAbort?.abort(); context?.video?.pause(); discoveryUI?.cancelPlayback(); hideResumeOverlay(); clearStillWatchingTimer(); hideStillWatchingPrompt(); await exitPlayerPresentationModes(); if(generation!==playGeneration||active!==context)return; await detachPlayback(); }
async function startPlayback(file, playbackContext = null) {
  if(document.body.classList.contains('games-active'))return false;
  watchParty?.beforePlayback(playbackContext);
  window.dispatchEvent(new CustomEvent('cinema-playback-start'));
  if(document.fullscreenElement===playerMediaShell()||document.fullscreenElement===active?.video){fullscreenIntent=true;fullscreenRestoreDeadline=Date.now()+6000;}
  if(!guestMode){
    const block=canStartKidPlayback(viewer,playbackContext);
    if(!block.allowed){hideResumeOverlay();showKidLimit(block,{file,playbackContext});return false;}
  }
  playbackRequestAbort?.abort();playbackRequestAbort=new AbortController();
  const requestSignal=AbortSignal.any([playbackRequestAbort.signal,AbortSignal.timeout(22000)]);
  const generation = ++playGeneration, selectedViewer = viewer;
  const reusableVideo=await detachPlayback({preserveVideo:true}); if (generation !== playGeneration) return false;
  closePlayerVersionMenu();updatePlayerVersionActions();
  $('playing-title').textContent = file.title; text('player-message', 'Opening…'); $('player-more-versions').hidden = true; setPlaybackHealth('Opening','Requesting a fresh TorBox link…');
  if (!$('player').open) $('player').showModal();
  if(playbackContext?.resumeIntent)updateResumeOverlay('Resuming '+(playbackContext.title||'your video')+'…','Opening the player and loading your saved position.');
  else if(playbackContext?.startOverIntent)updateResumeOverlay('Starting '+(playbackContext.title||'your video')+' over…','Opening the player from the beginning.');
  try {
    const result = await api('/api/playback', { method: 'POST', signal:requestSignal, data: { viewer: selectedViewer, videoId: file.id, startOver: playbackContext?.forceStartOver===true } });
    if (generation !== playGeneration || !$('player').open || selectedViewer !== viewer) return false;
    const video = reusableVideo || document.createElement('video'); video.controls = true; video.playsInline = true; video.preload = 'metadata'; video.playbackRate=getSettings().playbackRate;
    try{video.controlsList.remove('nofullscreen');}catch{}
    try{video.disablePictureInPicture=false;}catch{}
    const context = { file, partyGuest:partyGuestMode, mediaIdentity:result.mediaIdentity, playbackProof:result.playbackProof, viewer:selectedViewer, leaseId:result.leaseId, seq:0, video, mediaUrl:mediaUrl(result.mediaUrl), playbackContext, diagnosing:false, recovering:false, ready:false, started:false, timer:null, kidTimer:null, kidLastAt:0, kidLastPosition:0, bufferTimer:null, sleepTimer:null, healthyTimer:null, startupTimer:null, sourceLearned:false, lastTime:0, nextPromptActive:false, nextCountdownStart:null, nextWatchCredits:false, nextTransitionStarted:false, nextEnded:false, nextWarmAttempted:false, nextPrepareAbort:null, nextPreparePromise:null, nextPrepared:null, nextPrepareError:'', completedRecorded:false, eventAbort:new AbortController() };
    context.audioCheck = new PlaybackAudioCheck(); context.audioFailureHandled = false; context.audioConfirmed = false;
    active = context;watchParty?.onPlayback(context);if(video.parentElement!==$('video-slot'))$('video-slot').replaceChildren(video);setHealthSource(context);updatePlayerModeActions();
    const listen=(name,handler)=>video.addEventListener(name,handler,{signal:context.eventAbort.signal});
    const clearBuffer = () => { clearTimeout(context.bufferTimer); context.bufferTimer = null; };
    const recover = async (reason, diagnosis = null) => {
      if (active !== context || context.recovering || video.ended || (reason === 'buffer' && (!context.started || video.paused))) return;
      if(reason==='audio'){
        context.audioFailureHandled=true;
        if(playbackContext){playbackContext.audioRecovery=true;noteAudioDecodeFailure(playbackContext.current,playbackContext.sourceInfo);}
        clearTimeout(context.healthyTimer);video.pause();
      }
      if (!getSettings().autoRecovery) { hideResumeOverlay(); setPlaybackHealth(reason==='buffer'?'Buffering':'Playback problem','Automatic recovery is off.'); text('player-message', reason === 'buffer' ? 'Playback is buffering. Automatic recovery is off in Settings.' : (diagnosis?.message||'Playback failed. Automatic recovery is off in Settings.'), true); return; }
      if(watchParty?.isActive()){video.pause();clearBuffer();hideResumeOverlay();text('player-message','Watch party paused. Leave the party before choosing a different source.',true);return;}
      context.recovering = true; clearBuffer();clearTimeout(context.startupTimer);clearTimeout(context.healthyTimer); hidePauseCard(); void saveProgress(context); video.pause();
      if(playbackContext){
        const current=Number.isFinite(video.currentTime)?video.currentTime:0;
        // Each silent version plays a few seconds while its sound is checked.
        // Resume every later version from where sound first failed.
        if(reason==='audio'&&!Number.isFinite(playbackContext.audioRecoveryOrigin))playbackContext.audioRecoveryOrigin=current;
        playbackContext.recoveryPosition=reason==='audio'?playbackContext.audioRecoveryOrigin:current;
      }
      $('player-more-versions').hidden=true;
      const checking=Math.max(1,new Set(playbackContext?.recoveryTried||[]).size)+1;
      setPlaybackHealth('Recovering',reason==='audio'?'No audio decoded. Checking another version for sound…':reason==='buffer'?'Switching to a lower-resolution source…':'Finding another source…');
      text('player-message', reason==='audio'?`No sound from this version in this browser. Checking version ${checking} for sound…`:reason === 'buffer' ? 'Buffering · trying another source (maximum 3 total)…' : 'Stream failed · trying another source (maximum 3 total)…');
      context.lastRecoveryReason=reason;
      if(playbackContext)playbackContext.recoveryError='';
      const moved = playbackContext ? await discoveryUI.recoverPlayback(playbackContext,{signal:context.eventAbort.signal,onProgress:stage=>{if(active===context){setPlaybackHealth('Preparing version',stage);text('player-message',stage);}}}) : false;
      if (moved) return;
      if (active !== context) return;
      const attempts=Math.max(1,new Set(playbackContext?.recoveryTried||[]).size);
      const remaining=Math.max(0,Number(playbackContext?.recoveryRemaining)||0);
      context.recovering = false; hideResumeOverlay();
      if(reason==='audio'){
        // Report what was actually checked; never claim nothing exists while
        // untried versions remain, regardless of their cache status.
        let summary=attempts===1?'This version plays without sound in this browser.':`Checked ${attempts} versions; none had sound this browser can play.`;
        if(playbackContext?.recoveryError==='SLOW_DOWN')summary+=' TorBox preparation is limited to a few versions per minute. Wait a moment, then check more.';
        if(playbackContext?.recoveryError==='PREPARATION_PENDING'||playbackContext?.recoveryError==='CREATE_UNCERTAIN')summary+=' TorBox has not finished confirming or preparing the alternative. It may still be downloading; check its status in Browse all versions.';
        else if(playbackContext?.recoveryError&&playbackContext.recoveryError!=='SLOW_DOWN')summary+=' The alternative could not be prepared. Try again or browse all versions.';
        summary+=remaining>0?` ${remaining} more version${remaining===1?' is':'s are'} available to check.`:' No more compatible versions were found in the current results. Find other versions to refresh the search.';
        setPlaybackHealth('No sound',summary);text('player-message',summary,true);
        const more=$('player-more-versions');more.textContent=remaining>0?`Check more versions (${remaining})`:'Find other versions';more.hidden=false;
        return;
      }
      setPlaybackHealth('Could not play',diagnosis?.message||'Automatic recovery could not find a working alternative.'); text('player-message', `${diagnosis?.message||'Playback failed.'} Automatic recovery stopped after ${attempts} source${attempts===1?'':'s'}. Find other versions to see more choices.`, true);
      const more=$('player-more-versions');more.textContent='Find other versions';more.hidden=false;
    };
    context.browseAllVersions = () => {
      if(active!==context||context.recovering||!playbackContext?.current||watchParty?.isActive())return;
      if(!Number.isFinite(playbackContext.audioRecoveryOrigin)&&Number.isFinite(video.currentTime))
        playbackContext.recoveryPosition=Math.max(0,video.currentTime);
      void discoveryUI.openPlaybackAlternatives(playbackContext);
    };
    context.checkMoreVersions = () => {
      if(active!==context||context.recovering||!playbackContext)return;
      if(context.lastRecoveryReason!=='audio'||!(playbackContext.recoveryRemaining>0)){context.browseAllVersions();return;}
      playbackContext.recoveryAllowance=Math.max(1,new Set(playbackContext.recoveryTried||[]).size)+MORE_AUDIO_RECOVERY_ATTEMPTS;
      playbackContext.recoveryUncachedAllowance=new Set(playbackContext.recoveryUncachedTried||[]).size+1;
      void recover('audio');
    };
    const checkAudio = () => {
      if(active!==context||!context.ready||context.recovering||context.audioConfirmed||!playbackContext?.sourceInfo||!['movie','series'].includes(playbackContext?.current?.type))return;
      const state=context.audioCheck.sample(video,performance.now(),document.visibilityState==='visible'||playerIsPiP(context));
      if(state==='missing'&&!context.audioFailureHandled)void recover('audio');
      else if(state==='decoded'&&playbackContext&&Number.isFinite(playbackContext.audioRecoveryOrigin)){playbackContext.audioRecoveryOrigin=undefined;playbackContext.recoveryAllowance=undefined;}
    };
    const armBuffer = () => {
      if (!context.started || video.paused || video.ended || context.recovering) return;
      setPlaybackHealth('Buffering','Waiting for the current stream…');clearBuffer(); context.bufferTimer = setTimeout(() => recover('buffer'), getSettings().bufferSeconds * 1000);
    };
    listen('loadedmetadata', () => {
      if (active !== context || context.recovering) return;
      const local = playbackContext ? recentForContext(playbackContext) : null;
      const remotePercent=playbackContext?.forceStartOver?0:trakt.remotePercent(playbackContext?.current,context.viewer);
      const remotePosition=Number.isFinite(video.duration)?video.duration*remotePercent/100:0;
      let position = Number.isFinite(playbackContext?.recoveryPosition)?Math.max(0,playbackContext.recoveryPosition):playbackContext?.forceStartOver ? 0 : (local ? resumePosition(local) : (result.progress.position || remotePosition));
      const rewind = Number(playbackContext?.rewindOnResumeSeconds) || 0;
      if (rewind > 0 && position > 0) position = Math.max(0, position - rewind);
      if (Number.isFinite(video.duration) && position > 0) video.currentTime = Math.min(position, Math.max(0, video.duration - .25));
      context.ready = true;updatePlayerModeActions();setPlaybackHealth('Ready',position>0?'Resume point loaded.':'Ready to play.');
      if (playbackContext&&!context.partyGuest) { recordRecent(playbackContext, position, video.duration || 0); scheduleRecentRender(true); }
      text('player-message', position > 0 ? `Resuming ${formatResumeTime(position)}` : '');
      if(playbackContext?.resumeIntent)updateResumeOverlay('Resuming at '+formatResumeTime(position)+'…','Your saved position is loaded. Starting playback now.');
      else if(playbackContext?.startOverIntent)updateResumeOverlay('Starting from the beginning…','The video is ready. Starting playback now.');
      if(watchParty?.mediaReady(context))return;
      video.play().catch(error => { if (active === context && error.name === 'NotAllowedError') {clearTimeout(context.startupTimer);hideResumeOverlay();text('player-message', 'Tap play');} });
    });
    listen('playing', () => { if (active === context) {
      // The old media element remains visible while TorBox prepares another
      // copy. Native Play must not clear the in-flight recovery guard.
      if(context.recovering){video.pause();return;}
      context.started = true; context.recovering = false; clearTimeout(context.startupTimer); hideResumeOverlay(); clearBuffer(); hidePauseCard(); void refreshWakeLockForPlayback(context); if(!context.sleepTimer)armSleepTimer(context); armStillWatchingTimer(); context.kidLastAt=Date.now();context.kidLastPosition=Number.isFinite(video.currentTime)?video.currentTime:0;if(!context.kidTimer)context.kidTimer=setInterval(()=>tickKidUsage(context),5000); setPlaybackHealth('Playing','Video is playing. Checking audio decoding…'); text('player-message', '');trakt.playing(context);checkAudio();
      clearTimeout(context.healthyTimer);if(!context.partyGuest&&getSettings().autoLearnSources&&playbackContext?.sourceInfo&&!context.sourceLearned)context.healthyTimer=setTimeout(()=>{if(active===context&&!context.recovering&&!video.paused&&video.currentTime>5&&(context.audioConfirmed||context.audioCheck.state==='decoded')){rememberSourceSuccess(playbackContext.current,playbackContext.sourceInfo);context.sourceLearned=true;setHealthSource(context);}},15000);
    } });
    listen('canplay',()=>{clearBuffer();updatePlayerModeActions();if(active===context&&context.started&&!video.paused)setPlaybackHealth('Playing','Stream is ready.');});
    listen('enterpictureinpicture',()=>{updatePlayerModeActions();void refreshWakeLockForPlayback(context);});
    listen('leavepictureinpicture',()=>{updatePlayerModeActions();void refreshWakeLockForPlayback(context);});
    listen('timeupdate', () => { if (active !== context || !context.ready) return;checkAudio();if(context.recovering||context.audioFailureHandled&&!context.audioConfirmed&&context.audioCheck.state!=='decoded')return; if (Math.abs(video.currentTime - context.lastTime) > .2) { context.lastTime = video.currentTime; clearBuffer(); } updateNextEpisodePrompt(context); if(video.paused)updatePauseCard(context); });
    for(const name of ['seeking','seeked','pause','volumechange'])listen(name,checkAudio);
    listen('waiting', armBuffer); listen('stalled',()=>{setPlaybackHealth('Stalled','The browser reports that data stopped arriving.');armBuffer();});
    listen('pause', () => { if(active===context){tickKidUsage(context,true);trakt.paused(context);} if (active === context && !context.recovering) { clearTimeout(context.healthyTimer);releaseWakeLock(); if(!stillWatchingPromptActive&&!video.ended)clearStillWatchingTimer(); saveProgress(context); if(stillWatchingPromptActive){hidePauseCard();setPlaybackHealth('Still watching?','Tap Keep watching to continue.');}else if(!$('kid-limit-dialog').open){setPlaybackHealth('Paused','Playback is paused.');updatePauseCard(context);} } });
    listen('seeking', () => { if(active===context)updatePlayerVersionActions(); });
    listen('seeked', () => {
      if(active!==context)return;
      updatePlayerVersionActions();
      if(context.ready&&context.started)saveProgress(context);
    });
    listen('ended', async () => {
      if (active !== context) return; tickKidUsage(context,true);trakt.stopped(context,true); clearBuffer(); hidePauseCard(); void saveProgress(context);
      context.nextEnded=true;markPlaybackCompleted(context);
      clearTimeout(context.healthyTimer);setPlaybackHealth('Finished','Playback completed.');await releaseWakeLock();
      if(active!==context)return;
      if(!queuedNext(context)){hideUpNextCard();text('player-message','Finished');return;}
      if(getSettings().autoNext){renderUpNextCard(context,{ended:true});await openNextEpisode(context,{fromEnded:true});}
      else{context.nextPromptActive=true;renderUpNextCard(context,{ended:true});text('player-message','Finished');}
    });
    listen('error', async () => {
      if (active !== context || context.diagnosing) return; hideResumeOverlay(); context.diagnosing = true; clearBuffer();clearTimeout(context.startupTimer);
      setPlaybackHealth('Playback error','Diagnosing the failed stream…');const diagnosis = await diagnosePlaybackFailure(context.mediaUrl, video.error?.code);
      if (active !== context || generation !== playGeneration) return;
      if (diagnosis.kind !== 'cancelled') { await recover('error',diagnosis); return; }
      text('player-message', diagnosis.message, true);
    });
    context.timer=setInterval(()=>{if(active===context&&!video.paused)saveProgress(context);},10000);
    context.startupTimer=setTimeout(()=>{if(active===context&&!context.started){hideResumeOverlay();void recover('startup',{message:'This stream did not start within 25 seconds.'});}},INITIAL_MEDIA_TIMEOUT_MS);
    video.src=context.mediaUrl;video.load();return true;
  } catch (error) { if (generation===playGeneration) {hideResumeOverlay();} if (generation===playGeneration) {setPlaybackHealth('Could not start',error.message);text('player-message',error.message,true);} return false; }
}
$('play-next-now').addEventListener('click',()=>{if(active&&queuedNext(active))void openNextEpisode(active,{fromEnded:active.nextEnded===true||active.video?.ended===true});});
$('watch-credits').addEventListener('click',()=>{
  const context=active;if(!context||!queuedNext(context))return;
  context.nextWatchCredits=true;context.nextPromptActive=false;context.nextCountdownStart=null;hideUpNextCard();
  if(getSettings().autoNext)void ensureNextPrepared(context);
  text('player-message','Watching credits · the next episode will start when this one ends.');
});
async function rejectCurrentSource(){
  if(watchParty?.isActive()){text('player-message','Leave the watch party before changing sources.',true);return;}
  const context=active,playback=context?.playbackContext,source=playback?.sourceInfo;if(!context||!playback?.current||!source)return;
  if(context.recovering)return;
  const generation=playGeneration;
  context.recovering=true;clearTimeout(context.healthyTimer);
  playback.recoveryPosition=Number.isFinite(context.video.currentTime)?context.video.currentTime:0;
  setSourceBad(playback.current,source,true);
  setPlaybackHealth('Recovering','Source blocked on this device. Finding another source…');
  await saveProgress(context);if(active!==context||generation!==playGeneration)return;
  context.video.pause();const moved=await discoveryUI.recoverPlayback(playback,{signal:context.eventAbort.signal,manual:true,onProgress:stage=>{if(active===context){setPlaybackHealth('Preparing version',stage);text('player-message',stage);}}});
  if(!moved&&active===context){context.recovering=false;setPlaybackHealth('Needs attention','No acceptable alternative source was found.');text('player-message','That source is now avoided, but no automatic alternative was available.',true);}
}
$('health-sound-good').addEventListener('click',()=>{const p=active?.playbackContext;if(!p?.sourceInfo||active.recovering)return;active.audioConfirmed=true;if(!active.partyGuest){setAudioFeedback(p.current,p.sourceInfo,'good');rememberSourceSuccess(p.current,p.sourceInfo);active.sourceLearned=true;}setPlaybackHealth('Playing','Sound confirmed on this device.');});
$('health-source-bad').addEventListener('click',()=>rejectCurrentSource());

// This deliberate menu replaces the risky one-tap rejection controls. Manual
// changes prefer cached preparation, preserve exact episode checks and the same
// video element/position. A failed search does not poison source memory.
$('player-version-toggle').addEventListener('click',()=>{
  const context=active,menu=$('player-version-menu'),toggle=$('player-version-toggle');
  if(!context?.playbackContext?.sourceInfo||context.recovering)return;
  if(watchParty?.isActive()){text('player-message','Leave the watch party before choosing another version.',true);return;}
  menu.hidden=!menu.hidden;toggle.setAttribute('aria-expanded',String(!menu.hidden));
});
document.addEventListener('pointerdown',event=>{
  const menu=$('player-version-menu');
  if(!menu.hidden&&!menu.contains(event.target)&&!$('player-version-toggle').contains(event.target))closePlayerVersionMenu();
});
$('player').addEventListener('keydown',event=>{
  if(event.key==='Escape'&&!$('player-version-menu').hidden){
    event.preventDefault();event.stopPropagation();closePlayerVersionMenu();
  }
},true);
async function changePlayerVersion(){
  closePlayerVersionMenu();
  const context=active,playback=context?.playbackContext,source=playback?.sourceInfo;
  if(!context||!playback?.current||!source||context.recovering)return;
  if(watchParty?.isActive()){text('player-message','Leave the watch party before choosing another version.',true);return;}
  if(!context.ready||context.video.readyState<1||context.video.seeking){
    text('player-message','Finishing the current seek. Try New version once the video is ready.');
    updatePlayerVersionActions();
    return;
  }
  const avoid=$('player-version-avoid').checked;
  const wasPlaying=!context.video.paused&&!context.video.ended;
  context.recovering=true;
  playback.recoveryPosition=Number.isFinite(context.video.currentTime)?Math.max(0,context.video.currentTime):0;
  playback.forceStartOver=false;playback.rewindOnResumeSeconds=0;
  clearTimeout(context.healthyTimer);hidePauseCard();
  void saveProgress(context);
  context.video.pause();
  updatePlayerVersionActions();
  setPlaybackHealth('Changing version','Checking a different source…');
  text('player-message','Finding another version. Your playback position is saved.');
  const moved=await discoveryUI.recoverPlayback(playback,{signal:context.eventAbort.signal,manual:true,onProgress:stage=>{if(active===context){setPlaybackHealth('Preparing version',stage);text('player-message',stage);}}});
  if(moved){if(avoid)setSourceBad(playback.current,source,true);return;}
  if(active!==context)return;
  context.recovering=false;updatePlayerVersionActions();
  const remaining=Math.max(0,Number(playback.recoveryRemaining)||0);
  const limited=playback.recoveryError==='SLOW_DOWN';
  const notice=limited?'TorBox is limiting version checks. Try again shortly.':['PREPARATION_PENDING','CREATE_UNCERTAIN'].includes(playback.recoveryError)?'TorBox has not finished preparing the alternative. Check its status in Browse all versions.':playback.recoveryError&&playback.recoveryError!=='NO_CACHED_BROWSER_SOURCE'?'The alternative could not be prepared. Try again or browse all versions.':remaining>0?'Other versions may still be available. Tap New version again to keep checking.':'No other compatible version could be opened from the current results. Browse all versions to refresh the search.';
  setPlaybackHealth('Current version retained',notice);
  text('player-message',notice+' The original version was not blocked.',true);
  if(wasPlaying)context.video.play().catch(()=>text('player-message',notice+' Tap play to continue.',true));
}
$('player-new-version').addEventListener('click',()=>{void changePlayerVersion();});
$('player-browse-versions').addEventListener('click',()=>{closePlayerVersionMenu();active?.browseAllVersions?.();});
$('player-all-sources').addEventListener('click',()=>{closePlayerVersionMenu();active?.browseAllVersions?.();});
$('player-external').addEventListener('click',()=>{closePlayerVersionMenu();openActiveExternally();});
$('keep-watching').addEventListener('click',()=>{
  if(!active)return;
  const block=canStartKidPlayback(viewer,active.playbackContext);if(!block.allowed){hideStillWatchingPrompt();showKidLimit(block);return;}
  clearStillWatchingTimer();hideStillWatchingPrompt();text('player-message','');
  active.video.play().catch(()=>text('player-message','Tap play to continue.'));
});
$('kid-limit-dialog').addEventListener('cancel',event=>event.preventDefault());
$('kid-parent-options').addEventListener('click',()=>{
  $('kid-limit-pin-form').hidden=false;$('kid-limit-pin').value='';text('kid-limit-pin-message','');
  setTimeout(()=>$('kid-limit-pin').focus(),0);
});
$('kid-limit-pin-form').addEventListener('submit',async event=>{
  event.preventDefault();const button=event.submitter;button.disabled=true;text('kid-limit-pin-message','Checking…');
  try{
    const ok=await verifyParentPin($('kid-limit-pin').value);$('kid-limit-pin').value='';
    if(!ok){text('kid-limit-pin-message','Incorrect PIN.',true);return;}
    $('kid-limit-pin-form').hidden=true;$('kid-parent-actions').hidden=false;text('kid-limit-pin-message','');
  }catch(error){text('kid-limit-pin-message',error.message,true);}
  finally{button.disabled=false;}
});
$('kid-add-15').addEventListener('click',()=>{grantKidExtension(viewer,{minutes:15});resumeAfterKidParentAction();});
$('kid-add-30').addEventListener('click',()=>{grantKidExtension(viewer,{minutes:30});resumeAfterKidParentAction();});
$('kid-add-episode').addEventListener('click',()=>{grantKidExtension(viewer,{episodes:1});resumeAfterKidParentAction();});
$('kid-add-movie').addEventListener('click',()=>{grantKidExtension(viewer,{movies:1});resumeAfterKidParentAction();});
$('kid-reset-limit').addEventListener('click',()=>{resetKidAllowance(viewer);resumeAfterKidParentAction();});
$('kid-turn-off').addEventListener('click',()=>{updateKidProfile(viewer,{enabled:false});resumeAfterKidParentAction();});
$('player').addEventListener('pointerdown',()=>{
  if(active&&!stillWatchingPromptActive&&!active.video.paused)resetStillWatchingTimer();
});
$('toggle-fullscreen').addEventListener('click',async()=>{
  const shell=playerMediaShell(),video=active?.video;
  if(document.fullscreenElement===shell||document.fullscreenElement===video){fullscreenIntent=false;try{await document.exitFullscreen();}catch{}updatePlayerModeActions();return;}
  fullscreenIntent=true;await requestPlayerFullscreen();
});
$('toggle-pip').addEventListener('click',async()=>{
  const video=active?.video;
  if(!playerPiPSupported(video)){text('player-message','Picture in picture is not available in this browser.');return;}
  try{
    if(document.pictureInPictureElement===video)await document.exitPictureInPicture();
    else await video.requestPictureInPicture();
  }catch(error){
    const message=document.fullscreenElement?'Exit full screen and try Picture in picture again.':'Chrome could not start Picture in picture on this device.';
    text('player-message',message,true);
  }
  updatePlayerModeActions();
});
document.addEventListener('fullscreenchange',()=>{
  const shell=playerMediaShell(),video=active?.video,current=document.fullscreenElement;
  if(current===shell){
    fullscreenIntent=true;clearTimeout(fullscreenExitTimer);fullscreenExitTimer=null;showFullscreenExitControl();updatePlayerModeActions();return;
  }
  if(current===video){
    fullscreenIntent=true;clearTimeout(fullscreenExitTimer);fullscreenExitTimer=null;updatePlayerModeActions();
    if(playerFullscreenSupported())Promise.resolve(shell.requestFullscreen()).catch(()=>{});
    return;
  }
  hideFullscreenExitControl();
  if(!current&&fullscreenIntent){
    clearTimeout(fullscreenExitTimer);
    fullscreenExitTimer=setTimeout(()=>{
      fullscreenExitTimer=null;
      if(fullscreenIntent&&Date.now()<=fullscreenRestoreDeadline&&$('player').open)void requestPlayerFullscreen({restoring:true});
      else{fullscreenIntent=false;updatePlayerModeActions();}
    },250);
  }else updatePlayerModeActions();
});
$('fullscreen-exit-overlay').addEventListener('click',async event=>{event.preventDefault();event.stopPropagation();fullscreenIntent=false;hideFullscreenExitControl();try{if(document.fullscreenElement)await document.exitFullscreen();}catch{}updatePlayerModeActions();});
playerMediaShell().addEventListener('pointerdown',event=>{
  if(document.fullscreenElement!==playerMediaShell())return;
  const control=$('fullscreen-exit-overlay'),wasHidden=control?.hidden!==false;
  showFullscreenExitControl();
  if(wasHidden&&event.target===active?.video){event.preventDefault();event.stopPropagation();}
},true);
if(screen.orientation?.addEventListener)screen.orientation.addEventListener('change',noteOrientationChange);
window.addEventListener('orientationchange',noteOrientationChange);
$('close-player').addEventListener('click', () => $('player').close());
$('player').addEventListener('close', () => {closePlayerVersionMenu();void stopPlayback();});
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') { tickKidUsage(active,true);saveProgress(active, true); if(!playerIsPiP(active))releaseWakeLock();else void refreshWakeLockForPlayback(active); } else if(active&&!active.video.paused){active.kidLastAt=Date.now();active.kidLastPosition=Number.isFinite(active.video.currentTime)?active.video.currentTime:0;void refreshWakeLockForPlayback(active);} });
document.addEventListener('keydown',event=>{
  if(!$('player').open||!active||!getSettings().keyboardShortcuts||event.altKey||event.ctrlKey||event.metaKey)return;
  const tag=event.target?.tagName;if(['INPUT','TEXTAREA','SELECT','BUTTON'].includes(tag))return;
  const step=getSettings().seekSeconds,key=event.key.toLowerCase();
  if(key==='j'||key==='arrowleft'){event.preventDefault();resetStillWatchingTimer();active.video.currentTime=Math.max(0,active.video.currentTime-step);}
  else if(key==='l'||key==='arrowright'){event.preventDefault();resetStillWatchingTimer();const end=Number.isFinite(active.video.duration)?active.video.duration:active.video.currentTime+step;active.video.currentTime=Math.min(end,active.video.currentTime+step);}
});
window.addEventListener('pagehide', () => { tickKidUsage(active,true);saveProgress(active, true); });
$('open-drive-oauth').addEventListener('click', () => {
  const url = driveOauthUrl || 'https://api.torbox.app/v1/api/integration/oauth/google';
  window.open(url, '_blank', 'noopener,noreferrer');
  text('drive-connect-message', 'Authorize Google Drive in the new tab. When TorBox says it succeeded, copy that page address, come back here, and tap Finish connection. The site will read your clipboard when Chrome permits it; the box below is the fallback.');
});
$('finish-drive-connect').addEventListener('click', async () => {
  const button = $('finish-drive-connect'); button.disabled = true; text('drive-connect-message', 'Checking Google Drive…');
  let successUrl = $('drive-success-url').value.trim();
  if (!successUrl && navigator.clipboard?.readText) {
    try { successUrl = (await navigator.clipboard.readText()).trim(); } catch {}
  }
  $('drive-success-url').value = '';
  try {
    if (!successUrl) throw new Error('Copy the TorBox Google success-page address first, or paste it into the box.');
    const result = await api('/api/drive/connect', { method: 'POST', data: { successUrl } });
    driveConfigured = true; driveOauthUrl = result.oauthUrl || driveOauthUrl;
    $('drive-setup').hidden = true; $('drive-test-controls').hidden = false;
    $('drive-connected-until').textContent = result.expiresAt ? 'Connected until ' + new Date(result.expiresAt).toLocaleTimeString([], {hour:'numeric', minute:'2-digit'}) + '.' : '';
    text('drive-connect-message', '');
  } catch (error) { text('drive-connect-message', error.message, true); }
  finally { button.disabled = false; }
});
$('reconnect-drive').addEventListener('click', () => {
  driveConfigured = false; $('drive-setup').hidden = false; $('drive-test-controls').hidden = true; $('drive-connected-until').textContent = '';
});
$('start-drive-test').addEventListener('click', async () => {
  if (!driveSelected?.file?.id) return;
  const button = $('start-drive-test'); button.disabled = true; $('drive-progress').hidden = false; $('drive-ready-actions').hidden = true;
  text('drive-status', 'Starting TorBox → Google Drive transfer…'); $('drive-progress-bar').value = 0; $('drive-timing').textContent = '';
  try {
    const result = await api('/api/drive/test/start', { method: 'POST', data: { videoId: driveSelected.file.id, deleteMinutes: Number($('drive-delete-after').value), blockDownload: $('drive-block-download').checked } });
    driveRunId = result.id; updateDriveStatus(result); scheduleDrivePoll(800);
  } catch (error) { text('drive-status', error.message, true); }
  finally { button.disabled = false; }
});
$('delete-drive-now').addEventListener('click', async () => {
  if (!driveRunId) return;
  const button = $('delete-drive-now'); button.disabled = true;
  try { const result = await api('/api/drive/test/delete', { method: 'POST', data: { id: driveRunId } }); updateDriveStatus(result); stopDrivePolling(); }
  catch (error) { text('drive-status', error.message, true); }
  finally { button.disabled = false; }
});
$('copy-drive-link').addEventListener('click', async () => {
  const url = $('drive-open').href;
  try { await navigator.clipboard.writeText(url); $('drive-delete-note').textContent = 'Drive link copied. ' + $('drive-delete-note').textContent; }
  catch { text('drive-status', 'Could not copy automatically. Open the Drive player and copy its URL.', true); }
});
$('close-drive').addEventListener('click', () => $('drive-dialog').close());
function updateInstallButton(){
  const button=$('settings-install-app');if(!button)return;
  button.disabled=!deferredInstallPrompt;button.textContent=window.matchMedia?.('(display-mode: standalone)').matches?'Installed':'Install app';
}
window.addEventListener('beforeinstallprompt',event=>{event.preventDefault();deferredInstallPrompt=event;updateInstallButton();});
window.addEventListener('appinstalled',()=>{deferredInstallPrompt=null;updateInstallButton();text('settings-message','Installed.');});
function loadKidSettings(){
  const profile=getKidProfile(viewer),label=$('viewer').selectedOptions?.[0]?.textContent||viewer;
  $('kid-viewer-label').textContent=label;$('setting-kid-mode').checked=profile.enabled;
  const useHours=profile.timeLimitMinutes>=60&&profile.timeLimitMinutes%60===0;
  $('setting-kid-time-unit').value=useHours?'hours':'minutes';
  $('setting-kid-time').value=String(useHours?profile.timeLimitMinutes/60:profile.timeLimitMinutes);
  $('setting-kid-episodes').value=String(profile.episodeLimit);$('setting-kid-movies').value=String(profile.movieLimit);$('setting-kid-reset').value=profile.resetMode;
  $('kid-usage-summary').textContent=formatKidUsage(profile);
  $('parent-pin-change').textContent=hasParentPin()?'Change Parent PIN':'Set Parent PIN';
}
function loadSettingsForm(){
  const settings=getSettings();loadKidSettings();
  $('setting-interface-mode').value=settings.interfaceMode;
  $('setting-resolution').value=settings.resolution;
  const external=getExternalPreferences();$('setting-external-player').value=external.player;$('setting-external-return').checked=external.returnPrompt;$('setting-external-button').checked=external.showButton;$('setting-external-failure').checked=external.offerOnFailure;
  $('setting-rewind').value=String(settings.resumeRewindSeconds);
  $('setting-buffer').value=String(settings.bufferSeconds);
  $('setting-recent-limit').value=String(settings.recentLimit);
  $('setting-auto-next-delay').value=String(settings.autoNextDelaySeconds);
  $('setting-credits-lead').value=String(settings.creditsLeadSeconds);
  $('setting-playback-rate').value=String(settings.playbackRate);
  $('setting-sleep-timer').value=String(settings.sleepTimerMinutes);
  $('setting-still-watching').value=String(settings.stillWatchingMinutes);
  $('setting-seek').value=String(settings.seekSeconds);
  $('setting-size-profile').value=settings.sourceSizeProfile;
  $('setting-watchlist-limit').value=String(settings.watchlistLimit);
  $('setting-drive-delete').value=String(settings.driveDeleteMinutes);
  $('setting-next-up-limit').value=String(settings.nextUpLimit);
  $('setting-search-history-limit').value=String(settings.searchHistoryLimit);
  $('setting-auto-next').checked=settings.autoNext;
  $('setting-auto-recovery').checked=settings.autoRecovery;
  $('setting-pause-overlay').checked=settings.pauseOverlay;
  $('setting-drive-watch-only').checked=settings.driveWatchOnly;
  $('setting-keep-awake').checked=settings.keepAwake;
  $('setting-keyboard-shortcuts').checked=settings.keyboardShortcuts;
  $('setting-show-episode-progress').checked=settings.showEpisodeProgress;
  $('setting-remember-browse').checked=settings.rememberBrowse;
  $('setting-show-watchlist').checked=settings.showWatchlist;
  $('setting-cleanup-completed').checked=settings.cleanupCompletedEpisodes;
  $('setting-show-next-up').checked=settings.showNextUp;
  $('setting-show-search-history').checked=settings.showSearchHistory;
  $('setting-long-press').checked=settings.longPressShortcuts;
  $('setting-playback-health').checked=settings.showPlaybackHealth;
  $('setting-auto-learn-sources').checked=settings.autoLearnSources;
  $('setting-omdb-key').value=getRatingsKey();
  $('transfer-share').hidden=!navigator.share;$('transfer-key-wrap').hidden=true;$('transfer-api-key').value='';
  updateInstallButton();trakt.updateUI();text('settings-message','');text('transfer-message','');
}
function openSettingsDialog(){loadSettingsForm();if(!$('settings-dialog').open)$('settings-dialog').showModal();}
$('open-settings').addEventListener('click',()=>{if(kidEnabled()&&hasParentPin())requestParentPin('Enter the Parent PIN to open Settings.',openSettingsDialog);else openSettingsDialog();});
$('close-settings').addEventListener('click',()=>$('settings-dialog').close());
$('settings-form').addEventListener('submit',event=>{
  event.preventDefault();
  const enableKid=$('setting-kid-mode').checked;
  if(enableKid&&!hasParentPin()){text('settings-message','Set a Parent PIN before enabling Kid Mode.',true);return;}
  try{if($('setting-omdb-key').value.trim()!==getRatingsKey())setRatingsKey($('setting-omdb-key').value);}catch(error){text('settings-message',error.message,true);return;}
  const timeValue=Math.max(0,Number($('setting-kid-time').value)||0),timeMinutes=$('setting-kid-time-unit').value==='hours'?Math.round(timeValue*60):Math.round(timeValue);
  updateKidProfile(viewer,{
    enabled:enableKid,timeLimitMinutes:timeMinutes,
    episodeLimit:Math.max(0,Math.round(Number($('setting-kid-episodes').value)||0)),
    movieLimit:Math.max(0,Math.round(Number($('setting-kid-movies').value)||0)),
    resetMode:$('setting-kid-reset').value
  });
  saveSettings({
    interfaceMode:$('setting-interface-mode').value,
    resolution:$('setting-resolution').value,
    resumeRewindSeconds:Number($('setting-rewind').value),
    bufferSeconds:Number($('setting-buffer').value),
    recentLimit:Number($('setting-recent-limit').value),
    autoNext:$('setting-auto-next').checked,
    autoNextDelaySeconds:Number($('setting-auto-next-delay').value),
    creditsLeadSeconds:Number($('setting-credits-lead').value),
    autoRecovery:$('setting-auto-recovery').checked,
    pauseOverlay:$('setting-pause-overlay').checked,
    driveWatchOnly:$('setting-drive-watch-only').checked,
    driveDeleteMinutes:Number($('setting-drive-delete').value),
    playbackRate:Number($('setting-playback-rate').value),
    sleepTimerMinutes:Number($('setting-sleep-timer').value),
    stillWatchingMinutes:Number($('setting-still-watching').value),
    keepAwake:$('setting-keep-awake').checked,
    keyboardShortcuts:$('setting-keyboard-shortcuts').checked,
    seekSeconds:Number($('setting-seek').value),
    showEpisodeProgress:$('setting-show-episode-progress').checked,
    rememberBrowse:$('setting-remember-browse').checked,
    sourceSizeProfile:$('setting-size-profile').value,
    showWatchlist:$('setting-show-watchlist').checked,
    watchlistLimit:Number($('setting-watchlist-limit').value),
    cleanupCompletedEpisodes:$('setting-cleanup-completed').checked,
    showNextUp:$('setting-show-next-up').checked,
    nextUpLimit:Number($('setting-next-up-limit').value),
    showSearchHistory:$('setting-show-search-history').checked,
    searchHistoryLimit:Number($('setting-search-history-limit').value),
    longPressShortcuts:$('setting-long-press').checked,
    showPlaybackHealth:$('setting-playback-health').checked,
    autoLearnSources:$('setting-auto-learn-sources').checked
  });
  saveExternalPreferences({player:$('setting-external-player').value,returnPrompt:$('setting-external-return').checked,showButton:$('setting-external-button').checked,offerOnFailure:$('setting-external-failure').checked});
  updatePlayerVersionActions();
  try{sessionStorage.setItem('tw-source-resolution',$('setting-resolution').value)}catch{}
  applyInterfaceMode();loadKidSettings();renderRecent();discoveryUI.settingsChanged();resetStillWatchingTimer();if(active?.video){active.video.playbackRate=getSettings().playbackRate;if(active.video.paused)updatePauseCard(active);else hidePauseCard();setHealthSource(active);setPlaybackHealth(active.video.paused?'Paused':'Playing','Settings updated.');} text('settings-message','Saved.');
});
$('reset-settings').addEventListener('click',()=>{resetSettings();resetExternalPreferences();updatePlayerVersionActions();try{sessionStorage.removeItem('tw-source-resolution')}catch{}applyInterfaceMode();loadSettingsForm();renderRecent();discoveryUI.settingsChanged();resetStillWatchingTimer();});
$('kid-reset-allowance').addEventListener('click',()=>{resetKidAllowance(viewer);loadKidSettings();applyInterfaceMode();text('settings-message','Kid allowance reset.');});
function openParentPinChange(){
  const existing=hasParentPin();$('parent-pin-change-title').textContent=existing?'Change Parent PIN':'Set Parent PIN';
  $('parent-pin-current-wrap').hidden=!existing;$('parent-pin-current').required=existing;
  $('parent-pin-current').value='';$('parent-pin-new').value='';$('parent-pin-confirm').value='';text('parent-pin-change-message','');
  if(!$('parent-pin-change-dialog').open)$('parent-pin-change-dialog').showModal();
}
$('parent-pin-change').addEventListener('click',openParentPinChange);
$('close-parent-pin-change').addEventListener('click',()=>$('parent-pin-change-dialog').close());
$('parent-pin-change-form').addEventListener('submit',async event=>{
  event.preventDefault();const button=event.submitter;button.disabled=true;text('parent-pin-change-message','Saving…');
  try{
    const existing=hasParentPin(),current=$('parent-pin-current').value,next=$('parent-pin-new').value,confirm=$('parent-pin-confirm').value;
    if(existing&&!(await verifyParentPin(current))){text('parent-pin-change-message','Current PIN is incorrect.',true);return;}
    if(!/^\d{4,8}$/.test(next)){text('parent-pin-change-message','Use a 4 to 8 digit PIN.',true);return;}
    if(next!==confirm){text('parent-pin-change-message','The new PIN entries do not match.',true);return;}
    await setParentPin(next);$('parent-pin-change-dialog').close();loadKidSettings();text('settings-message',existing?'Parent PIN changed.':'Parent PIN set.');
  }catch(error){text('parent-pin-change-message',error.message,true);}
  finally{button.disabled=false;}
});
$('transfer-create').addEventListener('click',async()=>{const button=$('transfer-create');button.disabled=true;try{await beginSetupTransfer()}catch(error){text('transfer-message',error.message,true)}finally{button.disabled=false}});
$('transfer-key-continue').addEventListener('click',async()=>{const button=$('transfer-key-continue'),apiKey=$('transfer-api-key').value.trim();button.disabled=true;try{await api('/api/owner/unlock',{method:'POST',data:{apiKey}});await publishSetupTransfer(apiKey)}catch(error){text('transfer-message',error.message,true)}finally{button.disabled=false}});
$('transfer-copy').addEventListener('click',async()=>{if(!activeSetupTransferLink)return;try{await navigator.clipboard.writeText(activeSetupTransferLink);text('transfer-message','Transfer link copied. Open it on the other device.')}catch{$('transfer-link').focus();$('transfer-link').select();text('transfer-message','Copy the selected transfer link.')}});
$('transfer-share').addEventListener('click',async()=>{if(!activeSetupTransferLink||!navigator.share)return;try{await navigator.share({title:'TorBox Web setup transfer',text:'Open this one-time link on the device you want to set up.',url:activeSetupTransferLink})}catch(error){if(error?.name!=='AbortError')text('transfer-message','This device could not open the share sheet.',true)}});
$('settings-clear-learning').addEventListener('click',()=>{if(confirm('Clear learned source preferences, audio feedback, bad-source blocks, and per-title quality choices on this device?')){clearSourceMemory();text('settings-message','Source learning cleared.');}});
$('settings-clear-searches').addEventListener('click',()=>{if(confirm('Clear search history for this viewer on this device?')){clearSearchHistory(viewer);discoveryUI.settingsChanged();text('settings-message','Search history cleared.');}});
$('settings-install-app').addEventListener('click',async()=>{if(!deferredInstallPrompt){text('settings-message',window.matchMedia?.('(display-mode: standalone)').matches?'The app is already installed.':'Use Chrome’s Add to Home screen / Install app command if the install prompt is not available.');return;}const prompt=deferredInstallPrompt;deferredInstallPrompt=null;await prompt.prompt();await prompt.userChoice.catch(()=>{});updateInstallButton();});
$('settings-check-status').addEventListener('click',async()=>{text('settings-message','Checking TorBox…');const ok=await checkTorBoxStatus(true);text('settings-message',ok?(torboxStatusCache?.official==='issue'?'TorBox API is reachable, but its status page reports an issue.':'TorBox API is reachable.'):(torboxStatusCache?.message||'TorBox is unavailable.'),!ok);});
$('retry-torbox-status').addEventListener('click',()=>checkTorBoxStatus(true));
watchParty=createWatchParty({api,getPlayback:()=>active,playFile:startPlayback,isAllowed:()=>!getKidProfile(viewer).enabled||partyKidApproved,isSignedIn:()=>!!sessionToken&&(!guestMode||partyGuestMode),getViewer:()=>viewer,isPartyGuest:()=>partyGuestMode,adoptPartySession,onGuestExit:exitPartySession,onInvitation:enterPartyLobby,requestAccess:requestPartyAccess});
$('login-watch-party').addEventListener('click',()=>{enterPartyLobby();watchParty.open();});
$('party-lobby-open').addEventListener('click',()=>watchParty.open());
$('party-lobby-leave').addEventListener('click',async()=>{
  if(partyGuestMode){await watchParty.leave();return;}
  if($('watch-party-dialog').open)$('watch-party-dialog').close();partyLobbyActive=false;partyKidApproved=false;document.body.classList.remove('party-invite-mode');
  if(partyTokenFromHash())history.replaceState(null,'',location.pathname+location.search);await bootstrap();
});
window.addEventListener('watch-party-start',()=>{resetNextEpisodeState(active,{abortPreparation:true});});
discoveryUI = createDiscoveryUI({ api, play: startPlayback, externalPlayback:prepareExternalPlayback, canExternalPlayback, externalPreference:()=>getExternalPreferences().player, guard: ensureTorBoxReady, resumeActivity:{ show:showResumeOverlay, update:updateResumeOverlay, hide:hideResumeOverlay } });
if('serviceWorker' in navigator)window.addEventListener('load',()=>navigator.serviceWorker.register('./sw.js').catch(()=>{}));
window.addEventListener('sports-playback-start',()=>{void stopPlayback();if($('player').open)$('player').close();});
window.addEventListener('games-playback-start',()=>{void stopPlayback();if($('player').open)$('player').close();for(const id of ['title-dialog','source-dialog','quick-actions-dialog'])if($(id).open)$(id).close();});
bootstrap();
