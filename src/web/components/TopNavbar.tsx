import React from 'react';
import { ProfileHeader } from './ProfileHeader';
import { AudioControlButton } from './AudioControlButton';
import brand21Icon from '../../Public/brand21Icon-164.webp';
import { Download } from 'lucide-react';
import { APK_DOWNLOAD_URL, APK_FILENAME, APK_VERSION } from '../utils/apkDownload';

export type DesktopTab = 'all' | 'lobby' | 'social' | 'stats' | 'events' | 'store' | 'admin';

interface TopNavbarProps {
  unreadCount?: number;
  appNotifications?: {
    id: string;
    type: string;
    content: string;
    is_read: boolean;
    created_at: string;
    metadata?: any;
  }[];
  onMarkAllAsRead?: () => void;
  onMarkAsRead?: (id: string) => void;
  onChallengeClick?: (inviteData: any) => void;
  onDeleteRead?: () => void;
  onDeleteNotification?: (id: string) => void;
  activeTab: DesktopTab;
  onTabChange: (tab: DesktopTab) => void;
  leftCollapsed?: boolean;
  rightCollapsed?: boolean;
  onToggleLeft?: () => void;
  onToggleRight?: () => void;
  isAdmin?: boolean;
}

export function TopNavbar({
  unreadCount,
  appNotifications,
  onMarkAllAsRead,
  onMarkAsRead,
  onChallengeClick,
  onDeleteRead,
  onDeleteNotification,
}: TopNavbarProps) {
  return (
    <header className="lg:hidden shrink-0 border-b border-white/[0.04] sticky top-0 z-30">
      <div className="bg-slate-900/80 backdrop-blur-2xl px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          
          <div className="flex items-center gap-2">
            <img src={brand21Icon} alt="Kasino21 logo" className="w-10 h-10 sm:w-8 sm:h-8 rounded-lg object-cover" />
            <h1 className="hidden sm:block text-xl font-display font-black text-transparent bg-clip-text bg-gradient-to-b from-casino-gold to-yellow-600">
              KASINO21
            </h1>
          </div>

          
          <div className="flex items-center gap-2">
            <a
              href={APK_DOWNLOAD_URL}
              download={APK_FILENAME}
              title={`Descargar App Android (APK ${APK_VERSION})`}
              aria-label={`Descargar App Android APK ${APK_VERSION}`}
              className="inline-flex items-center justify-center gap-1.5 h-9 px-2.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/35 text-emerald-200 text-xs font-bold transition-colors shrink-0"
            >
              <Download className="w-4 h-4 text-emerald-300" aria-hidden="true" />
              <span className="hidden sm:inline">APK</span>
            </a>
            <AudioControlButton />
            <ProfileHeader
              compact
              appNotifications={appNotifications}
              unreadCount={unreadCount}
              onMarkAllAsRead={onMarkAllAsRead}
              onMarkAsRead={onMarkAsRead}
              onChallengeClick={onChallengeClick}
              onDeleteRead={onDeleteRead}
              onDeleteNotification={onDeleteNotification}
            />
          </div>
          </div>
        </div>
    </header>
  );
}
