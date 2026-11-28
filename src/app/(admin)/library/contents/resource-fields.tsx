'use client';

import { AdminAssetField } from '@/app/(admin)/components/admin-asset-field.js';
import { libraryIconPath } from '@/lib/library-contracts.js';
import { libraryAssetApiBase } from './library-ui.js';
import styles from './library.module.css';

export function ResourceFields({
  type,
  coverPath,
  iconPath,
  assetBase,
  onCoverPath,
  onIconPath,
}: {
  type: string;
  coverPath: string | null;
  iconPath: string | null;
  assetBase: string | null;
  onCoverPath: (value: string | null) => void;
  onIconPath: (value: string | null) => void;
}) {
  const endpoint = () => libraryAssetApiBase(window.location.pathname);
  return (
    <div className={styles.grid}>
      <AdminAssetField
        label="封面"
        kind="cover"
        value={coverPath}
        assetBase={assetBase}
        endpoint={endpoint}
        onChange={onCoverPath}
      />
      <AdminAssetField
        label="Icon"
        kind="icon"
        value={iconPath}
        fallbackPath={libraryIconPath(type, null)}
        assetBase={assetBase}
        endpoint={endpoint}
        onChange={onIconPath}
      />
    </div>
  );
}
