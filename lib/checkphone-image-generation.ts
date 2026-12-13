import { saveChatImageToIndexedDB } from "./chat-asset-storage";
import type {
  CheckPhoneImageFields,
  CheckPhoneInstagramPayload,
  CheckPhoneInstagramPost,
  CheckPhoneSnapshot,
  CheckPhoneXiaohongshuNote,
  CheckPhoneXiaohongshuPayload,
} from "./checkphone-config";
import { readPhoneSnapshotCache, savePhoneSnapshot } from "./checkphone-storage";
import { generateImageFromConfiguredApi } from "./image-generation-service";
import { loadImageGenerationSettings } from "./settings-storage";

export const CHECKPHONE_IMAGES_UPDATED_EVENT = "checkphone-images-updated";

type XiaohongshuCollection = "homeNotes" | "videoNotes" | "myNotes";
type ImageItem = CheckPhoneInstagramPost | CheckPhoneXiaohongshuNote;

const MAX_CONCURRENT_IMAGES = 2;
const PERSON_IN_SCENE = /人物|自拍|人像|合照|合影|全身照|半身照|男[人子孩生]|女[人子孩生]|少女|少年|脸部|人脸|人群|一[位名]人|一个人(?:坐|站|走|躺)|\b(?:selfies?|portraits?|people|persons?|women|woman|men|man|girls?|boys?|faces?|group photos?)\b/i;
const scheduled = new Set<string>();
const queue: Array<{ key: string; run: () => Promise<void> }> = [];
let activeCount = 0;

function drainQueue(): void {
  while (activeCount < MAX_CONCURRENT_IMAGES && queue.length) {
    const job = queue.shift()!;
    activeCount += 1;
    void job.run().catch(() => {
      console.warn("[CheckPhone] Could not update image generation status.");
    }).finally(() => {
      scheduled.delete(job.key);
      activeCount -= 1;
      drainQueue();
    });
  }
}

async function cropToSquare(blob: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(blob);
  try {
    if (bitmap.width === bitmap.height) return blob;
    const size = Math.min(bitmap.width, bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Cannot crop image");
    context.drawImage(bitmap, (bitmap.width - size) / 2, (bitmap.height - size) / 2, size, size, 0, 0, size, size);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((result) => result ? resolve(result) : reject(new Error("Cannot encode image")), blob.type);
    });
  } finally {
    bitmap.close();
  }
}

function enqueueImages<Collection extends "posts" | XiaohongshuCollection, Payload extends Record<Collection, ImageItem[]>>(
  snapshot: CheckPhoneSnapshot<Payload>,
  collection: Collection,
): void {
  if (!loadImageGenerationSettings().enabled) return;
  const instagram = collection === "posts";
  const isCurrentSnapshot = () => readPhoneSnapshotCache(snapshot.characterId, snapshot.appId)?.updatedAt === snapshot.updatedAt;

  for (const item of snapshot.payload[collection]) {
    if (item.imageAssetId || item.imageGenerationStatus) continue;
    const scene = item.imageDescription?.trim() || ("caption" in item
      ? item.caption.trim()
      : item.videoDescription?.trim() || `${item.title}\n${item.body}`.trim());
    if (!scene) continue;
    const key = JSON.stringify([snapshot.id, snapshot.updatedAt, collection, item.id]);
    if (scheduled.has(key)) continue;

    async function updateStatus(expectedStatus: CheckPhoneImageFields["imageGenerationStatus"], patch: CheckPhoneImageFields) {
      const saved = await savePhoneSnapshot(snapshot, {
        recordProjectionEvent: false,
        updatePayload(current) {
          const items = current[collection];
          const target = items.find((entry) => entry.id === item.id);
          if (!target || target.imageAssetId || target.imageGenerationStatus !== expectedStatus) return null;
          return { ...current, [collection]: items.map((entry) => entry === target ? { ...entry, ...patch } : entry) };
        },
      });
      if (saved && isCurrentSnapshot()) {
        window.dispatchEvent(new CustomEvent(CHECKPHONE_IMAGES_UPDATED_EVENT, { detail: snapshot.id }));
        return true;
      }
      return false;
    }

    async function run() {
      const settings = loadImageGenerationSettings();
      if (!settings.enabled || !isCurrentSnapshot()) return;
      if (!await updateStatus(undefined, { imageGenerationStatus: "pending", imageGenerationError: undefined })) return;

      const framing = instagram ? "方形（1:1）照片" : "适合小红书瀑布流展示的照片";
      let imageAssetId: string | undefined;
      let failure = "图片生成失败。";
      try {
        const result = await generateImageFromConfiguredApi({
          description: `生成一张${framing}，真实摄影风格、自然细节，不要添加文字、水印或社交媒体界面。\n画面内容：${scene}`,
          characterId: snapshot.characterId,
          useReferenceImage: (instagram || collection === "myNotes") && PERSON_IN_SCENE.test(scene),
          settings,
        });
        if (!result) {
          failure = "生图配置不完整。";
        } else {
          if (!isCurrentSnapshot()) return;
          failure = "无法将图片保存到本机。";
          const blob = instagram ? await cropToSquare(result.blob) : result.blob;
          imageAssetId = await saveChatImageToIndexedDB(blob);
        }
      } catch {}
      await updateStatus("pending", imageAssetId
        ? { imageAssetId, imageGenerationStatus: "generated", imageGenerationError: undefined }
        : { imageGenerationStatus: "failed", imageGenerationError: failure });
    }

    scheduled.add(key);
    queue.push({ key, run });
  }
  drainQueue();
}

export function enqueueInstagramImages(snapshot: CheckPhoneSnapshot<CheckPhoneInstagramPayload>): void {
  enqueueImages(snapshot, "posts");
}

export function enqueueXiaohongshuImages(
  snapshot: CheckPhoneSnapshot<CheckPhoneXiaohongshuPayload>,
  collection: XiaohongshuCollection,
): void {
  enqueueImages(snapshot, collection);
}
