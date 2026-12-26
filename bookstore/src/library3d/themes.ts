// Kitaplık temaları (3B salon). Kimlikler düz raf görünümüyle ortaktır.

import type { ShelfThemeId } from '../components/LibraryView';

export interface HallTheme {
  wood: string;
  woodDark: string;
  back: string;
  wall: string;
  wallTop: string;
  floor: string;
  floorLine: string;
  rug: string;
  metal: string;
  lamp: string;
  lampStrength: number;
  ambient: number;
  key: number;
  spines: readonly string[];
  gold: string;
  plaqueText: string;
  sign: string;
}

export const HALL_THEMES: Record<ShelfThemeId, HallTheme> = {
  classic: {
    wood: '#6b4228', woodDark: '#43271a', back: '#2f1c12', wall: '#3b2a20', wallTop: '#17100b',
    floor: '#5a3a25', floorLine: '#2d1a10', rug: '#5c1f22', metal: '#b98d4a', lamp: '#ffc987', lampStrength: 0.95,
    ambient: 1.25, key: 1.7,
    spines: ['#7a2424', '#2f5138', '#22395c', '#8a6630', '#55304a', '#9a7a50', '#443126', '#6b4524', '#2f4a47', '#93402a', '#c9b48c', '#1f2a36'],
    gold: '#e3bf78', plaqueText: '#2a1a0c', sign: '#e3bf78',
  },
  modern: {
    wood: '#263348', woodDark: '#151f30', back: '#0e1624', wall: '#17233a', wallTop: '#070c16',
    floor: '#1c2637', floorLine: '#0c1320', rug: '#123a4a', metal: '#6fd3e6', lamp: '#8fe6ff', lampStrength: 0.7,
    ambient: 1.3, key: 1.6,
    spines: ['#3d4f6a', '#0e7490', '#4338ca', '#0f766e', '#9f1239', '#5b677a', '#155e75', '#3730a3', '#1e40af', '#64748b', '#cbd5e1', '#111827'],
    gold: '#8fe6ff', plaqueText: '#06202a', sign: '#a5edff',
  },
  minimal: {
    wood: '#e6dccf', woodDark: '#cdbfae', back: '#d8cbbb', wall: '#efe8df', wallTop: '#f8f5f1',
    floor: '#d3bfa5', floorLine: '#b89f81', rug: '#e9e1d6', metal: '#a08a6c', lamp: '#fff3dc', lampStrength: 0.45,
    ambient: 2.0, key: 1.5,
    spines: ['#c9b8a3', '#a8b5a2', '#b9a7a0', '#8d9aa5', '#d8c7ae', '#94826e', '#c3a38b', '#7f8c7c', '#e6dccd', '#6f7a86', '#bfae93', '#a67f6b'],
    gold: '#7b6748', plaqueText: '#ffffff', sign: '#7b6748',
  },
  royal: {
    wood: '#1c2f63', woodDark: '#0f1c42', back: '#0a1430', wall: '#14224c', wallTop: '#060b1c',
    floor: '#2b2140', floorLine: '#140e22', rug: '#5a1530', metal: '#d4af37', lamp: '#ffdf9a', lampStrength: 0.85,
    ambient: 1.3, key: 1.7,
    spines: ['#7a2130', '#17503c', '#233a7a', '#5b2560', '#8f2a36', '#145254', '#38297a', '#6e2424', '#27496d', '#5a4117', '#d9c48a', '#0d1430'],
    gold: '#e6c766', plaqueText: '#1a1405', sign: '#e6c766',
  },
};
