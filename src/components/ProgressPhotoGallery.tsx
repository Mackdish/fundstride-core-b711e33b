import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ImagePlus, Trash2, Video } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { attachProgressPhoto, deleteProgressPhoto } from "@/lib/project-progress.functions";
import { FULL_IMAGE, THUMB_IMAGE, isImagePath, resizeImage, thumbnailPath } from "@/lib/image-compress";

type ProgressPhotoGalleryProps = {
  projectId: string;
  updateId: string;
  tenantId: string;
  editable?: boolean;
};

const MAX_MEDIA_BYTES = 100 * 1024 * 1024;
const EXTENSION_BY_TYPE: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
};

// Signed URLs stay valid for an hour and are reused for most of that time, so the
// browser can serve repeat views from its cache instead of downloading again.
const SIGNED_URL_TTL_SECONDS = 60 * 60;
const SIGNED_URL_REUSE_MS = 50 * 60 * 1000;
// File names are random UUIDs and never overwritten, so they can be cached for a year.
const STORAGE_CACHE_CONTROL = "31536000";

export function ProgressPhotoGallery({
  projectId,
  updateId,
  tenantId,
  editable = false,
}: ProgressPhotoGalleryProps) {
  const queryClient = useQueryClient();
  const [caption, setCaption] = useState("");
  const [uploading, setUploading] = useState(false);
  const queryKey = ["progress-photos", updateId];

  const { data: photos = [], isLoading, error } = useQuery({
    queryKey,
    queryFn: async () => {
      const { data, error: queryError } = await (supabase as any)
        .from("project_progress_photos")
        .select("id,project_id,progress_update_id,tenant_id,storage_path,caption,created_at")
        .eq("progress_update_id", updateId)
        .order("created_at", { ascending: true });
      if (queryError) throw queryError;

      const rows = data ?? [];
      if (!rows.length) return [];

      // One request signs every file for this update (instead of one request per file).
      const bucket = supabase.storage.from("progress-photos");
      const thumbPaths = rows.filter((p: any) => isImagePath(p.storage_path)).map((p: any) => thumbnailPath(p.storage_path));
      const [full, thumbs] = await Promise.all([
        bucket.createSignedUrls(rows.map((p: any) => p.storage_path), SIGNED_URL_TTL_SECONDS),
        thumbPaths.length ? bucket.createSignedUrls(thumbPaths, SIGNED_URL_TTL_SECONDS) : Promise.resolve({ data: [] as any[] }),
      ]);
      const urlFor = (result: { data: any[] | null }, path: string) =>
        result.data?.find((item: any) => item.path === path && !item.error)?.signedUrl ?? null;

      return rows.map((photo: any) => {
        const signedUrl = urlFor(full, photo.storage_path);
        // Photos uploaded before thumbnails existed fall back to the original.
        const thumbUrl = isImagePath(photo.storage_path) ? urlFor(thumbs, thumbnailPath(photo.storage_path)) : null;
        return { ...photo, signedUrl, thumbUrl: thumbUrl ?? signedUrl };
      });
    },
    staleTime: SIGNED_URL_REUSE_MS,
    gcTime: SIGNED_URL_REUSE_MS,
  });

  const deleteMutation = useMutation({
    mutationFn: (photoId: string) => deleteProgressPhoto({ data: { photo_id: photoId } }),
    onSuccess: async () => {
      toast.success("Photo deleted");
      await queryClient.invalidateQueries({ queryKey });
    },
    onError: (e: any) => toast.error(e?.message ?? "Unable to delete photo"),
  });

  async function uploadFiles(fileList: FileList | null) {
    const files = Array.from(fileList ?? []);
    if (!files.length) return;
    if (!tenantId) {
      toast.error("This project has no tenant assigned. Contact an administrator.");
      return;
    }

    const invalid = files.find((file) => !EXTENSION_BY_TYPE[file.type] || file.size > MAX_MEDIA_BYTES);
    if (invalid) {
      toast.error("Use JPEG, PNG, WebP, MP4, WebM, or MOV files up to 100 MB each.");
      return;
    }

    setUploading(true);
    let uploadedCount = 0;
    const failures: string[] = [];
    try {
      for (const file of files) {
        const isImage = file.type.startsWith("image/");
        let body: Blob = file;
        let extension = EXTENSION_BY_TYPE[file.type];
        let thumb: Blob | null = null;

        if (isImage) {
          try {
            const resized = await resizeImage(file, FULL_IMAGE);
            // Keep the original if it was already smaller than the re-encoded version.
            if (resized.blob.size < file.size) {
              body = resized.blob;
              extension = resized.extension;
            }
            thumb = (await resizeImage(file, THUMB_IMAGE)).blob;
          } catch (error) {
            console.warn("[Photos] Compression failed, uploading original:", error);
          }
        }

        const storagePath = `${tenantId}/${projectId}/${updateId}/${crypto.randomUUID()}.${extension}`;
        const bucket = supabase.storage.from("progress-photos");
        const { error: uploadError } = await bucket.upload(storagePath, body, {
          contentType: body.type || file.type,
          cacheControl: STORAGE_CACHE_CONTROL,
          upsert: false,
        });
        if (uploadError) {
          failures.push(`${file.name}: ${uploadError.message}`);
          continue;
        }
        if (thumb) {
          // A missing thumbnail only means the gallery shows the full image instead.
          const { error: thumbError } = await bucket.upload(thumbnailPath(storagePath), thumb, {
            contentType: thumb.type,
            cacheControl: STORAGE_CACHE_CONTROL,
            upsert: false,
          });
          if (thumbError) console.warn("[Photos] Thumbnail upload failed:", thumbError.message);
        }

        try {
          await attachProgressPhoto({
            data: {
              project_id: projectId,
              update_id: updateId,
              storage_path: storagePath,
              caption: caption.trim(),
            },
          });
          uploadedCount += 1;
        } catch (error: any) {
          await supabase.storage.from("progress-photos").remove([storagePath, thumbnailPath(storagePath)]);
          failures.push(`${file.name}: ${error?.message ?? "Could not attach photo"}`);
        }
      }

      if (uploadedCount > 0) {
        toast.success(`${uploadedCount} project file${uploadedCount === 1 ? "" : "s"} uploaded`);
        setCaption("");
        await queryClient.invalidateQueries({ queryKey });
      }
      if (failures.length) toast.error(failures.slice(0, 2).join(" · "));
    } finally {
      setUploading(false);
    }
  }

  return (
    <div className="space-y-3">
      {editable && (
        <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 p-3 space-y-2">
          <label className="block text-xs font-medium text-slate-600" htmlFor={`media-caption-${updateId}`}>
            Caption (optional)
          </label>
          <input
            id={`media-caption-${updateId}`}
            value={caption}
            maxLength={500}
            onChange={(event) => setCaption(event.target.value)}
            placeholder="Describe the site photos or video"
            className="w-full h-9 rounded-md border border-slate-200 bg-white px-3 text-sm"
          />
          <label className={`inline-flex h-9 cursor-pointer items-center justify-center gap-2 rounded-md border border-slate-200 bg-white px-3 text-sm ${uploading ? "opacity-50" : "hover:bg-slate-100"}`}>
            <ImagePlus className="h-4 w-4" />
            {uploading ? "Uploading files…" : "Add photos or videos"}
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime"
              multiple
              disabled={uploading}
              className="hidden"
              onChange={(event) => {
                void uploadFiles(event.target.files);
                event.target.value = "";
              }}
            />
          </label>
          <p className="text-xs text-slate-500">Multiple photos and videos supported. Images: JPEG, PNG, WebP. Videos: MP4, WebM, MOV. Maximum 100 MB per file.</p>
        </div>
      )}

      {isLoading ? (
        <p className="text-xs text-slate-500">Loading photos…</p>
      ) : error ? (
        <p className="text-xs text-red-600">Photos could not be loaded. Check access and try again.</p>
      ) : photos.length === 0 ? (
        editable ? <p className="text-xs text-slate-500">No photos attached to this update yet.</p> : null
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {photos.map((photo: any) => (
            <figure key={photo.id} className="min-w-0 overflow-hidden rounded-lg border border-slate-200 bg-white">
              {photo.signedUrl ? (
                <div className="bg-slate-100">
                  {/\.(mp4|webm|mov)$/i.test(photo.storage_path ?? "") ? (
                    <video src={photo.signedUrl} controls preload="none" className="max-h-64 w-full" aria-label={photo.caption || "Project progress video"} />
                  ) : (
                    <a href={photo.signedUrl} target="_blank" rel="noreferrer" className="block">
                      <img src={photo.thumbUrl} alt={photo.caption || "Project progress photo"} loading="lazy" decoding="async" className="h-32 w-full object-cover" />
                    </a>
                  )}
                </div>
              ) : (
                <div className="h-32 bg-slate-100 flex items-center justify-center text-xs text-slate-500">Media unavailable</div>
              )}
              {(photo.caption || editable) && (
                <figcaption className="p-2 flex items-start justify-between gap-2">
                  <span className="text-xs text-slate-600 break-words">{photo.caption || "Site photo"}</span>
                  {editable && (
                    <button
                      type="button"
                      title="Delete media"
                      aria-label="Delete media"
                      onClick={() => {
                        if (confirm("Delete this progress photo?")) deleteMutation.mutate(photo.id);
                      }}
                      disabled={deleteMutation.isPending}
                      className="shrink-0 text-red-600 hover:text-red-800 disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </figcaption>
              )}
            </figure>
          ))}
        </div>
      )}
    </div>
  );
}
