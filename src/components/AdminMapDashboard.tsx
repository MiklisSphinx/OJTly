'use client';

// =============================================================
// AdminMapDashboard.tsx (v5)
// Now matches the student map's EXACT pattern:
//   - Dynamic import of BOTH leaflet JS + CSS
//   - L stored in STATE (not ref)
//   - Map init effect depends on [L]
//   - Esri tiles (same as student map)
//   - typeof window check
// =============================================================

import { useEffect, useRef, useState, useMemo, useCallback } from 'react';
import { createClient } from '@/utils/supabase/client';

// ─── Types ───────────────────────────────────────────────────
interface OJTPost {
  id: string;
  title?: string;
  company_name?: string;
  location_name?: string;
  description?: string;
  latitude: number;
  longitude: number;
  required_skills?: string[] | string;
  skills?: string[] | string;
  vacancies?: number | string;
  work_type?: string;
  duration_hours?: number | string;
  allowance_type?: string;
  status?: string;
  course_category?: string;
  created_at?: string;
  companies?: { company_name: string; id?: string };
}

interface Application {
  id: string;
  post_id: string;
  student_id: string;
  status?: string;
  created_at?: string;
}

interface StudentProfile {
  id: string;
  skills: string[];
  course?: string;
  full_name?: string;
}

// ─── KNN Algorithms ──────────────────────────────────────────
function haversineDistance(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1 * Math.PI / 180)
    * Math.cos(lat2 * Math.PI / 180)
    * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function parseSkillsArray(skillsData: unknown): string[] {
  if (Array.isArray(skillsData)) return skillsData.filter((s): s is string => typeof s === 'string' && s.trim() !== '');
  if (typeof skillsData === 'string' && skillsData.trim()) {
    const t = skillsData.trim();
    if (t.startsWith('{') && t.endsWith('}')) return t.slice(1, -1).split(',').map(s => s.trim().replace(/^"|"$/g, '')).filter(Boolean);
    if (t.startsWith('[')) { try { const p = JSON.parse(t); if (Array.isArray(p)) return p.filter((s): s is string => typeof s === 'string' && s.trim() !== ''); } catch { /* */ } }
    return t.split(',').map(s => s.trim()).filter(Boolean);
  }
  return [];
}

function calculateSkillMatch(postSkillsRaw: unknown, studentSkills: string[]): number {
  const postSkills = parseSkillsArray(postSkillsRaw);
  if (postSkills.length === 0) return 0;
  if (!studentSkills || studentSkills.length === 0) return 0;
  const matched = postSkills.filter(ps =>
    studentSkills.some(s => s.toLowerCase().trim() === ps.toLowerCase().trim())
  );
  return Math.round((matched.length / postSkills.length) * 100);
}

function getKNNScore(
  post: OJTPost,
  loc: { lat: number; lng: number },
  studentSkills: string[],
  studentCourse?: string
): { score: number; courseMatch: boolean } {
  const dist = haversineDistance(loc.lat, loc.lng, post.latitude, post.longitude);
  const skillMatch = calculateSkillMatch(post.skills || post.required_skills, studentSkills);
  let courseMatch = false;
  if (studentCourse && post.course_category) {
    const n1 = studentCourse.toLowerCase().trim();
    const n2 = post.course_category.toLowerCase().trim();
    courseMatch = n1 === n2 || n1.includes(n2) || n2.includes(n1);
  }
  return {
    score: Math.round(Math.max(0, 50 - dist) + skillMatch * 0.5 + (courseMatch ? 10 : 0)),
    courseMatch
  };
}

function getMarkerColor(score: number): { bg: string; border: string } {
  if (score >= 70) return { bg: '#10b981', border: '#059669' };
  if (score >= 45) return { bg: '#3b82f6', border: '#2563eb' };
  return { bg: '#94a3b8', border: '#64748b' };
}

const SCHOOL_LOCATION = { lat: 10.7208, lng: 122.9720 };

// ✅ Same Esri tiles as student map
const TILE_URL = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}';

// ─── Component ───────────────────────────────────────────────
export default function AdminMapDashboard() {
  const supabase = createClient();

  const [posts, setPosts] = useState<OJTPost[]>([]);
  const [applications, setApplications] = useState<Application[]>([]);
  const [profiles, setProfiles] = useState<Map<string, StudentProfile>>(new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // ✅ L in STATE (not ref) — same as student map
  const [L, setL] = useState<any>(null);
  const [mapLoaded, setMapLoaded] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<any>(null);
  const markersRef = useRef<Map<string, any>>(new Map());

  const [selectedCompanyId, setSelectedCompanyId] = useState<string>('all');
  const [flyToTrigger, setFlyToTrigger] = useState(0);

  // ─── Fetch all data ───────────────────────────────────────
  const fetchAllData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { data: postsData, error: postsErr } = await supabase
        .from('ojt_posts')
        .select('*, companies(id, company_name)')
        .eq('is_deleted', false)
        .neq('status', 'taken_down');
      if (postsErr) throw postsErr;
      setPosts((postsData as OJTPost[]) || []);

      const { data: appsData, error: appsErr } = await supabase
        .from('applications')
        .select('id, post_id, student_id, status, created_at')
        .order('created_at', { ascending: false });
      if (appsErr) throw appsErr;
      setApplications((appsData as Application[]) || []);

      const { data: profilesData, error: profilesErr } = await supabase
        .from('profiles')
        .select('id, skills, course, full_name')
        .eq('role', 'student');
      if (profilesErr) throw profilesErr;

      const profileMap = new Map<string, StudentProfile>();
      (profilesData || []).forEach((p: any) => {
        const raw = p.skills as string[] | null;
        profileMap.set(p.id, {
          id: p.id,
          skills: raw ? raw.filter((s: any) => typeof s === 'string' && s.trim()) : [],
          course: p.course || '',
          full_name: p.full_name || ''
        });
      });
      setProfiles(profileMap);
    } catch (err: any) {
      console.error('Admin map data fetch error:', err);
      setError(err.message || 'Failed to load map data');
    } finally {
      setLoading(false);
    }
  }, [supabase]);

  useEffect(() => {
    fetchAllData();
  }, [fetchAllData]);

  // ─── Compute color-tier distribution ──────────────────────
  const tierStats = useMemo(() => {
    const counts = { green: 0, blue: 0, gray: 0, total: 0 };
    applications.forEach((app) => {
      const post = posts.find((p) => p.id === app.post_id);
      if (!post || typeof post.latitude !== 'number') return;
      const studentProfile = profiles.get(app.student_id);
      const skills = studentProfile?.skills || [];
      const course = studentProfile?.course;
      const { score } = getKNNScore(post, SCHOOL_LOCATION, skills, course);
      counts.total++;
      if (score >= 70) counts.green++;
      else if (score >= 45) counts.blue++;
      else counts.gray++;
    });
    return counts;
  }, [applications, posts, profiles]);

  // ─── Unique companies list for dropdown ───────────────────
  const companyList = useMemo(() => {
    const map = new Map<string, { id: string; name: string; postCount: number }>();
    posts.forEach((p) => {
      const cid = p.companies?.id;
      const cname = p.companies?.company_name || p.company_name || 'Unknown';
      if (!cid) return;
      if (map.has(cid)) {
        map.get(cid)!.postCount++;
      } else {
        map.set(cid, { id: cid, name: cname, postCount: 1 });
      }
    });
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [posts]);

  // ✅ EXACT same pattern as student map — dynamic import both JS + CSS
  useEffect(() => {
    Promise.all([import('leaflet'), import('leaflet/dist/leaflet.css')])
      .then(([m]) => {
        setL(m.default || m);
        setMapLoaded(true);
      })
      .catch(err => console.error('Leaflet load failed:', err));
  }, []);

  // ✅ Map init — depends on [L], same as student map
  useEffect(() => {
    const La = L as any;
    if (!containerRef.current || mapRef.current || !La || typeof window === 'undefined') return;

    const el = containerRef.current;

    // Clean any leftover Leaflet state
    if ((el as any)._leaflet_id) {
      try { (el as any)._leaflet_map?.remove(); } catch (e) {}
      delete (el as any)._leaflet_id;
      el.innerHTML = '';
    }

    // Fix marker icons
    delete (La.Icon.Default.prototype as any)._getIconUrl;
    La.Icon.Default.mergeOptions({
      iconRetinaUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-icon-2x.png',
      iconUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-icon.png',
      shadowUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-shadow.png',
    });

    const map = La.map(el, {
      center: [SCHOOL_LOCATION.lat, SCHOOL_LOCATION.lng],
      zoom: 12,
      minZoom: 3,
      maxZoom: 19,
      zoomControl: true,
      attributionControl: true,
      preferCanvas: true,
    });

    // ✅ Esri tiles — same as student map
    La.tileLayer(TILE_URL, {
      attribution: 'Tiles &copy; Esri',
      maxZoom: 19,
      minZoom: 3,
    }).addTo(map);

    mapRef.current = map;

    // invalidateSize as a safety net
    setTimeout(() => {
      try { map.invalidateSize(); } catch (e) {}
    }, 200);

    return () => {
      try {
        markersRef.current.forEach(m => m.remove());
        markersRef.current.clear();
        map.remove();
      } catch (e) {}
      mapRef.current = null;
    };
  }, [L]);

  // ─── Draw markers ─────────────────────────────────────────
  useEffect(() => {
    const La = L as any;
    const map = mapRef.current;
    if (!map || !La || !mapLoaded || posts.length === 0) return;

    const currentIds = new Set(posts.map((p) => p.id));
    markersRef.current.forEach((m, id) => {
      if (!currentIds.has(id)) {
        try { m.remove(); } catch (e) {}
        markersRef.current.delete(id);
      }
    });

    posts.forEach((post) => {
      if (typeof post.latitude !== 'number' || typeof post.longitude !== 'number') return;

      const { score } = getKNNScore(
        post,
        SCHOOL_LOCATION,
        ['HTML', 'CSS', 'JavaScript'],
        'BSCS'
      );
      const colors = getMarkerColor(score);
      const appCount = applications.filter((a) => a.post_id === post.id).length;
      const companyName = post.companies?.company_name || post.company_name || 'Company';
      const initial = (companyName || 'O').charAt(0).toUpperCase();
      const postStatus = (post.status || '').toLowerCase();
      let statusColor = '#f59e0b';
      if (postStatus === 'active') statusColor = '#10b981';
      else if (postStatus === 'taken_down') statusColor = '#ef4444';

      const size = score >= 70 ? 36 : score >= 45 ? 28 : 24;
      const fs = score >= 70 ? 13 : 11;

      const svgHtml = `<svg viewBox="0 0 ${size} ${size + 14}" xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="xMidYMid meet">
        <defs>
          <filter id="adm-${post.id}" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="2" stdDeviation="2" flood-color="rgba(0,0,0,0.3)"/></filter>
          <linearGradient id="admg-${post.id}" x1="0%" y1="0%" x2="0%" y2="100%"><stop offset="0%" stop-color="${colors.bg}"/><stop offset="100%" stop-color="${colors.border}"/></linearGradient>
        </defs>
        <path d="M${size / 2} ${size + 14} L ${size - 0.5} ${(size / 2) + 1} Q ${size - 0.5} 1 ${size / 2} 1 Q 0.5 1 0.5 ${(size / 2) + 1} Z" fill="url(#admg-${post.id})" stroke="${colors.border}" stroke-width="1.5" stroke-linejoin="round" filter="url(#adm-${post.id})"/>
        <text x="${size / 2}" y="${size / 2}" text-anchor="middle" dominant-baseline="central" fill="#fff" font-family="system-ui,sans-serif" font-weight="700" font-size="${fs}">${initial}</text>
        ${appCount > 0 ? `<circle cx="${size - 6}" cy="6" r="7" fill="${statusColor}" stroke="#fff" stroke-width="2"/><text x="${size - 6}" y="6" text-anchor="middle" dominant-baseline="central" fill="#fff" font-weight="900" font-size="8">${appCount}</text>` : ''}
      </svg>`;

      const popupHtml = `<div style="font-family:system-ui,sans-serif;min-width:200px;max-width:260px;padding:0;border-radius:12px;overflow:hidden;background:white;box-shadow:0 8px 20px rgba(0,0,0,0.15);">
        <div style="background:linear-gradient(135deg,${colors.bg},${colors.border});padding:10px 12px;">
          <h3 style="margin:0;color:white;font-size:13px;font-weight:800;">${post.title || post.location_name || companyName}</h3>
          <p style="margin:2px 0 0;color:white;font-size:10px;opacity:0.9;">${companyName}</p>
        </div>
        <div style="padding:10px 12px;background:#fafbfc;">
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:8px;">
            <div style="background:white;padding:6px 8px;border-radius:8px;border:1px solid #e5e7eb;">
              <div style="font-size:8px;color:#9ca3af;font-weight:700;">SLOTS</div>
              <div style="font-size:13px;font-weight:800;color:#1f2937;">${post.vacancies ?? 'N/A'}</div>
            </div>
            <div style="background:white;padding:6px 8px;border-radius:8px;border:1px solid #e5e7eb;">
              <div style="font-size:8px;color:#9ca3af;font-weight:700;">KNN SCORE</div>
              <div style="font-size:13px;font-weight:800;color:${colors.bg};">${score}</div>
            </div>
          </div>
          <div style="display:flex;justify-content:space-between;align-items:center;padding:6px 8px;background:${colors.bg}15;border-radius:8px;">
            <span style="font-size:9px;color:#475569;font-weight:600;">APPLICATIONS</span>
            <span style="font-size:12px;font-weight:800;color:${colors.border};">${appCount}</span>
          </div>
          <div style="margin-top:6px;font-size:9px;color:#64748b;">${post.location_name || 'No location name'}</div>
        </div>
      </div>`;

      const existing = markersRef.current.get(post.id);
      if (existing) {
        existing.setLatLng([post.latitude, post.longitude]);
        existing.setIcon(La.divIcon({
          html: svgHtml,
          className: '',
          iconSize: [size, size + 14],
          iconAnchor: [size / 2, size + 14],
          popupAnchor: [0, -(size + 10)],
        }));
        existing.setPopupContent(popupHtml);
      } else {
        const marker = La.marker([post.latitude, post.longitude], {
          icon: La.divIcon({
            html: svgHtml,
            className: '',
            iconSize: [size, size + 14],
            iconAnchor: [size / 2, size + 14],
            popupAnchor: [0, -(size + 10)],
          }),
          riseOnHover: true,
        }).bindPopup(popupHtml, { maxWidth: 280 }).addTo(map);
        markersRef.current.set(post.id, marker);
      }
    });
  }, [posts, applications, mapLoaded, L]);

  // ─── Fly to selected company ──────────────────────────────
  useEffect(() => {
    const La = L as any;
    const map = mapRef.current;
    if (!map || !La || !mapLoaded || flyToTrigger === 0) return;

    if (selectedCompanyId === 'all') {
      const pts: [number, number][] = posts
        .filter(p => typeof p.latitude === 'number')
        .map(p => [p.latitude, p.longitude]);
      if (pts.length >= 2) {
        try {
          map.fitBounds(La.latLngBounds(pts), { padding: [60, 60], maxZoom: 15, animate: true, duration: 0.8 });
        } catch (e) {}
      } else if (pts.length === 1) {
        map.setView(pts[0], 14, { animate: true });
      }
    } else {
      const companyPost = posts.find(p => p.companies?.id === selectedCompanyId);
      if (companyPost && typeof companyPost.latitude === 'number') {
        map.flyTo([companyPost.latitude, companyPost.longitude], 16, { duration: 1.2 });
        const marker = markersRef.current.get(companyPost.id);
        if (marker) {
          setTimeout(() => {
            try { marker.openPopup(); } catch (e) {}
          }, 1300);
        }
      }
    }
  }, [flyToTrigger, selectedCompanyId, mapLoaded, posts, L]);

  const handleCompanyChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    setSelectedCompanyId(e.target.value);
    setFlyToTrigger(prev => prev + 1);
  };

  const handleFitAll = () => {
    setSelectedCompanyId('all');
    setFlyToTrigger(prev => prev + 1);
  };

  // ─── Render ───────────────────────────────────────────────
  if (loading) {
    return (
      <div className="bg-white rounded-2xl border border-slate-100 p-12 flex flex-col items-center justify-center">
        <div className="w-10 h-10 border-4 border-blue-200 border-t-blue-600 rounded-full animate-spin mb-3" />
        <p className="text-sm text-slate-500 font-medium">Loading admin map &amp; stats...</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="bg-red-50 border border-red-200 rounded-2xl p-6 text-center">
        <p className="text-sm font-bold text-red-800">Failed to load map data</p>
        <p className="text-xs text-red-600 mt-1">{error}</p>
        <button onClick={fetchAllData} className="mt-3 px-4 py-2 bg-red-600 text-white text-xs font-bold rounded-lg hover:bg-red-700">
          Retry
        </button>
      </div>
    );
  }

  const tierPercentages = tierStats.total > 0 ? {
    green: Math.round((tierStats.green / tierStats.total) * 100),
    blue: Math.round((tierStats.blue / tierStats.total) * 100),
    gray: Math.round((tierStats.gray / tierStats.total) * 100),
  } : { green: 0, blue: 0, gray: 0 };

  return (
    <div className="space-y-4">
      {/* Header + Company Selector */}
      <div className="bg-white rounded-2xl border border-slate-100 shadow-sm p-4 sm:p-5">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div>
            <h2 className="text-lg sm:text-xl font-bold text-slate-800 flex items-center gap-2">
              <svg className="w-5 h-5 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 20l-5.447-2.724A1 1 0 013 16.382V5.618a1 1 0 011.447-.894L9 7m0 13l6-3m-6 3V7m6 10l4.553 2.276A1 1 0 0021 18.382V7.618a1 1 0 00-.553-.894L15 4m0 13V4m0 0L9 7" />
              </svg>
              OJT Posts Map &amp; Application Stats
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {posts.length} posts on map · {tierStats.total} applications analyzed
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <select
              value={selectedCompanyId}
              onChange={handleCompanyChange}
              className="px-3 py-2 bg-white border border-slate-200 rounded-xl text-sm font-medium text-slate-700 focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none cursor-pointer max-w-[200px]"
            >
              <option value="all">All Companies ({posts.length} posts)</option>
              {companyList.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.postCount})
                </option>
              ))}
            </select>
            <button
              onClick={handleFitAll}
              className="px-3 py-2 bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-bold rounded-xl transition-colors flex items-center gap-1.5 border border-blue-200"
              title="Show all markers"
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M4 8V4m0 0h4M4 4l5 5m11-1V4m0 0h-4m4 0l-5 5M4 16v4m0 0h4m-4 0l5-5m11 1l-5 5m5-5v4m0 0h-4" />
              </svg>
              Fit All
            </button>
            <button
              onClick={fetchAllData}
              className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl transition-colors flex items-center gap-1.5"
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
              </svg>
              Refresh
            </button>
          </div>
        </div>
      </div>

      {/* Tier Stats Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="bg-white rounded-2xl border-2 border-emerald-100 p-4 sm:p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-[10px] sm:text-xs text-slate-400 font-bold uppercase tracking-wider">Green Tier</p>
              <p className="text-2xl sm:text-3xl font-black text-emerald-600 mt-1">{tierStats.green}</p>
              <p className="text-[10px] text-slate-500 mt-0.5">{tierPercentages.green}% of applications</p>
            </div>
            <div className="w-10 h-10 sm:w-12 sm:h-12 rounded-xl bg-emerald-100 flex items-center justify-center">
              <div className="w-5 h-5 sm:w-6 sm:h-6 rounded-full bg-emerald-500" />
            </div>
          </div>
          <div className="mt-3 h-2 bg-slate-100 rounded-full overflow-hidden">
            <div className="h-full bg-emerald-500 rounded-full transition-all duration-500" style={{ width: `${tierPercentages.green}%` }} />
          </div>
          <p className="text-[9px] text-slate-400 mt-1.5">Score &ge; 70 · Top recommendation</p>
        </div>

        <div className="bg-white rounded-2xl border-2 border-blue-100 p-4 sm:p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-[10px] sm:text-xs text-slate-400 font-bold uppercase tracking-wider">Blue Tier</p>
              <p className="text-2xl sm:text-3xl font-black text-blue-600 mt-1">{tierStats.blue}</p>
              <p className="text-[10px] text-slate-500 mt-0.5">{tierPercentages.blue}% of applications</p>
            </div>
            <div className="w-10 h-10 sm:w-12 sm:h-12 rounded-xl bg-blue-100 flex items-center justify-center">
              <div className="w-5 h-5 sm:w-6 sm:h-6 rounded-full bg-blue-500" />
            </div>
          </div>
          <div className="mt-3 h-2 bg-slate-100 rounded-full overflow-hidden">
            <div className="h-full bg-blue-500 rounded-full transition-all duration-500" style={{ width: `${tierPercentages.blue}%` }} />
          </div>
          <p className="text-[9px] text-slate-400 mt-1.5">Score 45-69 · Worth considering</p>
        </div>

        <div className="bg-white rounded-2xl border-2 border-slate-100 p-4 sm:p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-[10px] sm:text-xs text-slate-400 font-bold uppercase tracking-wider">Gray Tier</p>
              <p className="text-2xl sm:text-3xl font-black text-slate-500 mt-1">{tierStats.gray}</p>
              <p className="text-[10px] text-slate-500 mt-0.5">{tierPercentages.gray}% of applications</p>
            </div>
            <div className="w-10 h-10 sm:w-12 sm:h-12 rounded-xl bg-slate-100 flex items-center justify-center">
              <div className="w-5 h-5 sm:w-6 sm:h-6 rounded-full bg-slate-400" />
            </div>
          </div>
          <div className="mt-3 h-2 bg-slate-100 rounded-full overflow-hidden">
            <div className="h-full bg-slate-400 rounded-full transition-all duration-500" style={{ width: `${tierPercentages.gray}%` }} />
          </div>
          <p className="text-[9px] text-slate-400 mt-1.5">Score &lt; 45 · Weak match</p>
        </div>
      </div>

      {/* Map */}
      <div className="bg-white rounded-2xl border border-slate-100 shadow-sm overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <svg className="w-4 h-4 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z" />
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 11a3 3 0 11-6 0 3 3 0 016 0z" />
            </svg>
            <h3 className="font-bold text-sm text-slate-800">Company Posts Location Map</h3>
          </div>
          <div className="flex items-center gap-3 text-[10px] text-slate-500">
            <span className="flex items-center gap-1"><div className="w-2 h-2 rounded-full bg-emerald-500" />Green (&ge;70)</span>
            <span className="flex items-center gap-1"><div className="w-2 h-2 rounded-full bg-blue-500" />Blue (45-69)</span>
            <span className="flex items-center gap-1"><div className="w-2 h-2 rounded-full bg-slate-400" />Gray (&lt;45)</span>
          </div>
        </div>
        <div
          ref={containerRef}
          style={{ width: '100%', height: '450px', minHeight: '350px', maxHeight: '550px', background: '#f1f5f9' }}
        />
        <div className="px-4 py-2 border-t border-slate-100 bg-slate-50/50">
          <p className="text-[10px] text-slate-500 italic">
            * Markers colored by KNN score from Silay Institute (default student location).
            Number badge = application count. Use the dropdown above to fly to a specific company.
          </p>
        </div>
      </div>
    </div>
  );
}
