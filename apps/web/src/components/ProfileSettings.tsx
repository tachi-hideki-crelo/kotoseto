import {
  AVATAR_MIMES,
  avatarPath,
  avatarUploadResultSchema,
  MAX_AVATAR_SIZE,
  profileNameSchema,
  type Snapshot,
} from "@taskroom/shared";
import { useEffect, useRef, useState } from "react";
import { api, errorMessage } from "../lib/api";
import { useOperation } from "../lib/workspace";
import { Avatar, Button, Field } from "./common";

export default function ProfileSettings({
  snapshot,
  disabled,
  onRefresh,
}: {
  snapshot: Snapshot;
  disabled: boolean;
  onRefresh: () => Promise<unknown>;
}) {
  const initial = snapshot.profile ?? {
    name: null,
    avatarId: null,
    version: 0,
    googleName: snapshot.user.name,
    googleImage: snapshot.user.image,
  };
  const [name, setName] = useState(snapshot.user.name);
  const [avatarId, setAvatarId] = useState(initial.avatarId);
  const [version, setVersion] = useState(initial.version);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const mounted = useRef(true);
  const operation = useOperation();
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview);
    },
    [preview],
  );
  async function choose(file: File | undefined) {
    if (!file || disabled || busy) return;
    setError(null);
    setSaved(false);
    if (
      file.size === 0 ||
      file.size > MAX_AVATAR_SIZE ||
      !AVATAR_MIMES.some((m) => m === file.type)
    ) {
      setError("JPEG・PNG・WebPの画像（2MBまで）を選択してください");
      return;
    }
    setBusy(true);
    try {
      const response = await fetch("/api/profile/avatar", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": file.type,
          "X-Upload-Id": crypto.randomUUID(),
        },
        body: file,
      });
      const body: unknown = await response.json();
      if (!response.ok)
        throw new Error(
          body &&
            typeof body === "object" &&
            "message" in body &&
            typeof body.message === "string"
            ? body.message
            : "画像を保存できませんでした",
        );
      const parsed = avatarUploadResultSchema.safeParse(body);
      if (!parsed.success)
        throw new Error("画像の保存結果を確認できませんでした");
      if (mounted.current) {
        setAvatarId(parsed.data.id);
        setPreview(URL.createObjectURL(file));
      }
    } catch (cause) {
      if (mounted.current) setError(errorMessage(cause));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  async function save() {
    if (disabled || busy) return;
    const parsed = profileNameSchema.safeParse(name);
    if (!parsed.success) {
      setError("名前は1〜60文字で入力してください");
      return;
    }
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const input = {
        name: parsed.data === initial.googleName ? null : parsed.data,
        avatarId,
        version,
      };
      const result = await api.profile.save({
        ...input,
        operationId: operation(input),
      });
      await onRefresh();
      if (mounted.current) {
        setVersion(result.version);
        setSaved(true);
      }
    } catch (cause) {
      if (mounted.current) setError(errorMessage(cause));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  return (
    <section className="profile-editor" aria-label="プロフィールの編集">
      <div className="settings-profile">
        {preview ? (
          <img
            className="profile-preview"
            src={preview}
            alt="選択したアイコン"
          />
        ) : (
          <Avatar
            person={{
              ...snapshot.user,
              image: avatarId ? avatarPath(avatarId) : initial.googleImage,
            }}
            size="large"
          />
        )}
        <div>
          <strong>{name || snapshot.user.name}</strong>
          <p>{snapshot.user.email}</p>
        </div>
      </div>
      <p className="form-hint">
        初期設定はGoogleアカウントの名前とアイコンです。ここでの変更はPC・スマホの両方に反映されます。
      </p>
      <Field label="表示する名前">
        <input
          value={name}
          maxLength={60}
          onChange={(e) => {
            setName(e.target.value);
            setSaved(false);
          }}
          disabled={disabled || busy}
          autoComplete="nickname"
        />
      </Field>
      <div className="profile-actions">
        <Button
          variant="outline"
          disabled={disabled || busy}
          onClick={() => {
            setName(initial.googleName);
            setSaved(false);
          }}
        >
          Googleの名前に戻す
        </Button>
        <label className={`button-like ${disabled || busy ? "disabled" : ""}`}>
          アイコンを変更
          <input
            className="visually-hidden"
            type="file"
            accept={AVATAR_MIMES.join(",")}
            aria-label="アイコン画像"
            disabled={disabled || busy}
            onChange={(e) => {
              void choose(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
        </label>
        <Button
          variant="outline"
          disabled={disabled || busy}
          onClick={() => {
            setAvatarId(null);
            setPreview(null);
            setSaved(false);
          }}
        >
          Googleのアイコンに戻す
        </Button>
      </div>
      <p className="form-hint">アイコン画像はJPEG・PNG・WebP、2MBまで。</p>
      {error && (
        <>
          <p className="form-error" role="alert">
            {error}
          </p>
          <Button
            variant="outline"
            disabled={disabled || busy}
            onClick={() => {
              setBusy(true);
              void api.profile
                .get()
                .then((fresh) => {
                  if (mounted.current) {
                    setName(fresh.name ?? fresh.googleName);
                    setAvatarId(fresh.avatarId);
                    setVersion(fresh.version);
                    setPreview(null);
                    setError(null);
                    setSaved(false);
                  }
                })
                .catch((cause) => {
                  if (mounted.current) setError(errorMessage(cause));
                })
                .finally(() => {
                  if (mounted.current) setBusy(false);
                });
            }}
          >
            最新のプロフィールを読み込む
          </Button>
        </>
      )}
      {saved && (
        <p className="form-hint" role="status">
          プロフィールを保存しました。
        </p>
      )}
      <Button disabled={disabled || busy} onClick={() => void save()}>
        {busy ? "保存中…" : "プロフィールを保存"}
      </Button>
    </section>
  );
}
