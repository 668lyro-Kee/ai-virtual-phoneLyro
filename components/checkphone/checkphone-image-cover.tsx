"use client";

import { useEffect, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { getChatImageFromIndexedDB } from "@/lib/chat-asset-storage";
import type { CheckPhoneAppId, CheckPhoneImageFields, CheckPhoneSnapshot } from "@/lib/checkphone-config";
import { CHECKPHONE_IMAGES_UPDATED_EVENT } from "@/lib/checkphone-image-generation";
import { readPhoneSnapshotCache } from "@/lib/checkphone-storage";

export function useCheckPhoneImageSnapshotUpdates<Payload>(
  characterId: string,
  appId: CheckPhoneAppId,
  setSnapshot: Dispatch<SetStateAction<CheckPhoneSnapshot<Payload> | null>>,
): void {
  useEffect(() => {
    function handleUpdate(event: Event) {
      if ((event as CustomEvent<string>).detail !== `${characterId}:${appId}`) return;
      setSnapshot(readPhoneSnapshotCache<Payload>(characterId, appId));
    }
    window.addEventListener(CHECKPHONE_IMAGES_UPDATED_EVENT, handleUpdate);
    return () => window.removeEventListener(CHECKPHONE_IMAGES_UPDATED_EVENT, handleUpdate);
  }, [characterId, appId, setSnapshot]);
}

export function CheckPhoneImageCover({
  image,
  alt,
  className,
  pendingLabel,
  children,
}: {
  image: CheckPhoneImageFields;
  alt: string;
  className: string;
  pendingLabel: string;
  children: ReactNode;
}) {
  const assetId = image.imageAssetId;
  const [asset, setAsset] = useState<{ id: string; url: string } | null>(null);

  useEffect(() => {
    if (!assetId) return;
    let cancelled = false;
    void getChatImageFromIndexedDB(assetId).then((url) => {
      if (!cancelled && url) setAsset({ id: assetId, url });
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [assetId]);

  const url = asset && asset.id === assetId ? asset.url : undefined;
  return (
    <div className={`${className}${url ? " cp-checkphone-image-cover--ready" : ""}`}>
      {url ? (
        <img className="cp-checkphone-generated-image" src={url} alt={alt} onError={() => setAsset((current) => current?.id === assetId ? null : current)} />
      ) : children}
      {!url && image.imageGenerationStatus === "pending" ? (
        <div className="cp-checkphone-image-status" role="status">{pendingLabel}</div>
      ) : null}
    </div>
  );
}
