import {
  BarChart3, BookOpen, Calculator, Database, KeyRound, ShieldCheck, Sparkles, Users,
} from 'lucide-react';

/*
 * Every page a role can be granted, in sidebar order. The keys match
 * backend/app/permissions.py, which is the source of truth for what each
 * key allows on the server; this file only adds the path and icon.
 *
 * The Roles page is not here on purpose: it is not grantable (whoever can
 * edit roles can give themselves anything), so only Administrators see it.
 */
export const PAGES = [
  { key: 'dashboard', section: 'Dashboard', label: 'Dashboard', path: '/', icon: BarChart3 },
  { key: 'ageing', section: 'Tools', label: 'Collection Ageing Builder', path: '/ageing', icon: Calculator },
  { key: 'brs', section: 'Tools', label: 'BRS Reconciliation', path: '/brs', icon: Sparkles },
  { key: 'datasets', section: 'Administration', label: 'Data Sources', path: '/datasets', icon: Database },
  { key: 'users', section: 'Administration', label: 'User Management', path: '/users', icon: Users },
  { key: 'brs_prompts', section: 'Administration', label: 'BRS Prompt Library', path: '/brs/prompts', icon: BookOpen },
  { key: 'ai_settings', section: 'Administration', label: 'AI Settings', path: '/ai-settings', icon: KeyRound },
];

export const ROLES_PAGE = { label: 'Roles', path: '/roles', icon: ShieldCheck };

export const pageIcon = (key) => PAGES.find((p) => p.key === key)?.icon;
