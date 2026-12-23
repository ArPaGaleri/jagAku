import React from 'react';
import {
  Film,
  Image as ImageIcon,
  Cloud,
  RefreshCw,
  Shield,
  Globe,
  Lock,
  FileText,
  Home,
  Download,
  Activity,
  BarChart3,
  Box,
  Database,
} from 'lucide-react';

interface BrandVisual {
  color: string;
  icon: React.ComponentType<{ className?: string }>;
}

export function getAppBrandVisual(nameOrImage: string): BrandVisual {
  const key = nameOrImage.toLowerCase();
  if (key.includes('jellyfin') || key.includes('plex')) {
    return { color: '#7C3AED', icon: Film };
  }
  if (key.includes('immich') || key.includes('photoprism')) {
    return { color: '#2563EB', icon: ImageIcon };
  }
  if (key.includes('nextcloud') || key.includes('owncloud')) {
    return { color: '#0284C7', icon: Cloud };
  }
  if (key.includes('syncthing')) {
    return { color: '#0EA5E9', icon: RefreshCw };
  }
  if (key.includes('pihole') || key.includes('adguard')) {
    return { color: '#DC2626', icon: Shield };
  }
  if (key.includes('nginx') || key.includes('traefik') || key.includes('caddy')) {
    return { color: '#EA580C', icon: Globe };
  }
  if (key.includes('vaultwarden') || key.includes('bitwarden')) {
    return { color: '#1D4ED8', icon: Lock };
  }
  if (key.includes('paperless')) {
    return { color: '#16A34A', icon: FileText };
  }
  if (key.includes('home-assistant') || key.includes('homeassistant')) {
    return { color: '#0284C7', icon: Home };
  }
  if (key.includes('qbittorrent') || key.includes('transmission')) {
    return { color: '#2563EB', icon: Download };
  }
  if (key.includes('uptime-kuma') || key.includes('uptime')) {
    return { color: '#16A34A', icon: Activity };
  }
  if (key.includes('grafana') || key.includes('prometheus')) {
    return { color: '#D97706', icon: BarChart3 };
  }
  if (key.includes('redis') || key.includes('postgres') || key.includes('mariadb')) {
    return { color: '#0F766E', icon: Database };
  }
  return { color: '#334155', icon: Box };
}

export const AppSquircleIcon: React.FC<{
  name: string;
  image?: string;
  size?: 'sm' | 'md' | 'lg';
}> = ({ name, image = '', size = 'md' }) => {
  const { color, icon: Icon } = getAppBrandVisual(`${name} ${image}`);
  const boxCls =
    size === 'sm'
      ? 'w-8 h-8 rounded-lg'
      : size === 'lg'
      ? 'w-11 h-11 rounded-xl'
      : 'w-10 h-10 rounded-xl';
  const iconCls = size === 'sm' ? 'w-4 h-4 text-white' : 'w-5 h-5 text-white';

  return (
    <div
      className={`${boxCls} flex items-center justify-center shrink-0 border-2 border-zinc-900 dark:border-zinc-950 shadow-[2px_2px_0px_#18181b] dark:shadow-[2px_2px_0px_#000000]`}
      style={{
        background: `linear-gradient(145deg, ${color}, ${color}dd)`,
      }}
    >
      <Icon className={iconCls} />
    </div>
  );
};
