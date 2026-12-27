import { currentLang } from '../i18n/urlLang';
import { getSupabase } from '../lib/supabaseLazy';
import { Destination, Tour, Lead, BusinessSettings, BlogPost, GalleryImage } from '../types';

// Columnas de business_settings que puede leer la web. NO incluye smtp_password (no debe llegar al navegador).
const PUBLIC_SETTINGS_COLUMNS = 'id,site_name,admin_email,whatsapp_number,whatsapp_welcome_message,instagram_url,facebook_url,tripadvisor_url,footer_address,created_at,updated_at,logo_url,favicon_url,google_reviews_widget,instagram_widget,smtp_host,smtp_port,smtp_user,smtp_from_email,smtp_from_name,home_views,hero_image_url,hero_title,hero_subtitle,google_analytics_id';

// Los textos pegados en el editor del panel guardan «&nbsp;» entre palabras: impiden que las líneas se corten
// y en el móvil el texto salía cortado por los lados. En la web pública se cambian por espacios normales.
const NBSP = /&nbsp;|\u00A0/g;
const fixSpaces = (item: any): any => {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
  const out: any = { ...item };
  for (const k of Object.keys(out)) {
    const v = out[k];
    if (typeof v === 'string' && NBSP.test(v)) out[k] = v.replace(NBSP, ' ');
    else if (k === 'destinations' && v && typeof v === 'object' && !Array.isArray(v)) out[k] = fixSpaces(v);
    NBSP.lastIndex = 0;
  }
  return out;
};

// Translation Interceptor
const applyTranslations = <T extends any>(data: T): T => {
  if (!data) return data;
  const merged = mergeTranslations(data);
  return (Array.isArray(merged) ? merged.map(fixSpaces) : fixSpaces(merged)) as T;
};

const mergeTranslations = <T extends any>(data: T): T => {
  if (!data) return data;
  
  // Get active language from localStorage (synced with LanguageContext)
  const lang = currentLang();
  
  // Spanish is the base language, no merge needed
  if (lang === 'es') return data;

  const mergeItem = (item: any): any => {
    if (!item || typeof item !== 'object') return item;
    let out = item;
    if (item.translations && item.translations[lang]) {
      // Overwrite base fields with the translated fields (solo los que tienen texto)
      const tr = Object.fromEntries(Object.entries(item.translations[lang]).filter(([, v]) => typeof v === 'string' ? v.trim() !== '' : v != null));
      out = { ...item, ...tr };
    }
    // Destino incluido dentro de un tour (tour.destinations)
    if (out.destinations && typeof out.destinations === 'object' && !Array.isArray(out.destinations)) {
      out = { ...out, destinations: mergeItem(out.destinations) };
    }
    return out;
  };

  if (Array.isArray(data)) {
    return data.map(mergeItem) as T;
  }
  
  return mergeItem(data) as T;
};

let settingsCache: { data: BusinessSettings | null; ts: number } | null = null;
let settingsPromise: Promise<BusinessSettings | null> | null = null;
let destsCache: { data: Destination[]; ts: number } | null = null;
let toursCache: { data: Tour[]; ts: number } | null = null;
const CACHE_TTL = 60_000; // 60 seconds

export const dbService = {
  // Storage
  uploadImage: async (file: File | Blob): Promise<string> => {
    let ext = 'jpg';
    if (file.type === 'image/png') ext = 'png';
    else if (file.type === 'image/webp') ext = 'webp';
    else if (file.type === 'image/jpeg') ext = 'jpg';
    else if ('name' in file && typeof file.name === 'string') {
        const fileExt = file.name.split('.').pop();
        if (fileExt) ext = fileExt;
    }
    
    const fileName = `${Date.now()}_${Math.random().toString(36).substring(7)}.${ext}`;
    
    const { error } = await (await getSupabase()).storage
      .from('images')
      .upload(fileName, file, { cacheControl: '31536000', upsert: false });

    if (error) {
      console.error('Storage upload error:', error);
      throw error;
    }

    const { data: publicData } = (await getSupabase()).storage
      .from('images')
      .getPublicUrl(fileName);

    return publicData.publicUrl;
  },

  // Destinations
  getDestinations: async (adminView = false): Promise<Destination[]> => {
    if (!adminView && destsCache && Date.now() - destsCache.ts < CACHE_TTL) {
      return applyTranslations(destsCache.data);
    }
    const { data, error } = await (await getSupabase()).from('destinations').select('*').order('created_at', { ascending: false });
    if (error) throw error;
    if (!adminView && data) {
      destsCache = { data, ts: Date.now() };
    }
    return adminView ? data : applyTranslations(data);
  },
  getDestination: async (id: string, adminView = false): Promise<Destination | null> => {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
    let query = (await getSupabase()).from('destinations').select('*');
    
    if (isUuid) {
      query = query.eq('id', id);
    } else {
      query = query.eq('slug', id);
    }
    
    const { data, error } = await query.single();
    if (error) return null;
    return adminView ? data : applyTranslations(data);
  },
  saveDestination: async (destination: Partial<Destination>): Promise<Destination> => {
    const { data, error } = await (await getSupabase()).from('destinations').upsert([destination]).select().single();
    if (error) throw error;
    destsCache = null;
    return data;
  },
  deleteDestination: async (id: string): Promise<void> => {
    const { error } = await (await getSupabase()).from('destinations').delete().eq('id', id);
    if (error) throw error;
    destsCache = null;
  },

  // Tours
  getTours: async (adminView = false): Promise<Tour[]> => {
    if (!adminView && toursCache && Date.now() - toursCache.ts < CACHE_TTL) {
      return applyTranslations(toursCache.data);
    }
    const { data, error } = await (await getSupabase()).from('tours').select('*, destinations(*)').order('created_at', { ascending: false });
    if (error) throw error;
    if (!adminView && data) {
      // En la web pública solo se muestran los tours activos (los desactivados no tienen página)
      const active = data.filter((t: any) => t.is_active !== false);
      toursCache = { data: active, ts: Date.now() };
      return applyTranslations(active);
    }
    return adminView ? data : applyTranslations(data);
  },
  getTour: async (id: string, adminView = false): Promise<Tour | null> => {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
    let query = (await getSupabase()).from('tours').select('*, destinations(*)');
    
    if (isUuid) {
      query = query.eq('id', id);
    } else {
      query = query.eq('slug', id);
    }

    const { data, error } = await query.single();
    if (error) return null;
    if (!adminView && data && data.is_active === false) return null;
    return adminView ? data : applyTranslations(data);
  },
  getToursByDestination: async (destinationId: string, adminView = false): Promise<Tour[]> => {
    const { data, error } = await (await getSupabase()).from('tours').select('*');
    if (error) throw error;
    const filtered = data.filter(t => (adminView || t.is_active !== false) && (t.destination_id === destinationId || (t.destination_ids && t.destination_ids.includes(destinationId))));
    return adminView ? filtered : applyTranslations(filtered);
  },
  saveTour: async (tour: Partial<Tour>): Promise<Tour> => {
    const { data, error } = await (await getSupabase()).from('tours').upsert([tour]).select().single();
    if (error) throw error;
    toursCache = null;
    return data;
  },
  deleteTour: async (id: string): Promise<void> => {
    const { error } = await (await getSupabase()).from('tours').delete().eq('id', id);
    if (error) throw error;
    toursCache = null;
  },

  // Leads
  createLead: async (lead: Partial<Lead>): Promise<void> => {
    const { error } = await (await getSupabase()).from('leads').insert([lead]);
    if (error) throw error;
  },
  getLeads: async (): Promise<Lead[]> => {
    const { data, error } = await (await getSupabase()).from('leads').select('*, tours(title)').order('created_at', { ascending: false });
    if (error) throw error;
    return data;
  },
  deleteLead: async (id: string): Promise<void> => {
    const { error } = await (await getSupabase()).from('leads').delete().eq('id', id);
    if (error) throw error;
  },
  updateLeadStatus: async (id: string, status: string): Promise<Lead> => {
    const { data, error } = await (await getSupabase()).from('leads').update({ status }).eq('id', id).select().single();
    if (error) throw error;
    return data;
  },

  // Business Settings
  getBusinessSettings: async (): Promise<BusinessSettings | null> => {
    if (settingsCache && Date.now() - settingsCache.ts < CACHE_TTL) {
      return settingsCache.data;
    }
    if (settingsPromise) {
      return settingsPromise;
    }
    settingsPromise = (async () => {
      try {
        const { data, error } = await (await getSupabase()).from('business_settings').select(PUBLIC_SETTINGS_COLUMNS).limit(1).single();
        if (error) return null;
        settingsCache = { data, ts: Date.now() };
        return data;
      } finally {
        settingsPromise = null;
      }
    })();
    return settingsPromise;
  },
  saveBusinessSettings: async (settings: Partial<BusinessSettings>): Promise<BusinessSettings> => {
    // La contraseña del correo (SMTP) ya no se guarda desde el panel: va en la variable SMTP_PASSWORD de Vercel.
    const { smtp_password: _omit, ...rest } = settings;
    const { data, error } = await (await getSupabase()).from('business_settings').upsert([rest]).select(PUBLIC_SETTINGS_COLUMNS).single();
    if (error) throw error;
    settingsCache = { data, ts: Date.now() };
    return data;
  },

  // Analytics
  incrementTourViews: async (id: string) => {
    await (await getSupabase()).rpc('increment_tour_views', { row_id: id });
  },
  incrementDestViews: async (id: string) => {
    await (await getSupabase()).rpc('increment_dest_views', { row_id: id });
  },
  incrementHomeViews: async () => {
    await (await getSupabase()).rpc('increment_home_views');
  },
  
  // Blog
  getBlogPosts: async (adminView = false): Promise<BlogPost[]> => {
    // Listados públicos: sin el texto completo de cada artículo (y las traducciones, solo si hacen falta)
    const listColumns = 'id,slug,category,title,excerpt,cover_image,author,published_at,is_published,views' + (currentLang() === 'es' ? '' : ',translations');
    let query = (await getSupabase()).from('blog_posts').select(adminView ? '*' : listColumns).order('published_at', { ascending: false });
    if (!adminView) {
      query = query.eq('is_published', true);
    }
    const { data, error } = await query;
    if (error) throw error;
    const posts = (data || []) as unknown as BlogPost[];
    return adminView ? posts : applyTranslations(posts); // Admin view needs raw translations object to edit it
  },
  getBlogPost: async (slugOrId: string, adminView = false): Promise<BlogPost | null> => {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(slugOrId);
    let query = (await getSupabase()).from('blog_posts').select('*');
    
    if (!adminView) query = query.eq('is_published', true);
    if (isUuid) query = query.eq('id', slugOrId);
    else query = query.eq('slug', slugOrId);
    
    const { data, error } = await query.single();
    if (error) {
      // Solo «no existe» (PGRST116) devuelve null; un fallo de red o un límite se lanza, para no mostrar
      // «Artículo no encontrado» a Google por un error pasajero (Search Console lo marcaba como Soft 404).
      if ((error as any).code === 'PGRST116') return null;
      throw error;
    }
    return adminView ? data : applyTranslations(data); // Admin view needs raw translations object
  },
  saveBlogPost: async (post: Partial<BlogPost>): Promise<BlogPost> => {
    const { data, error } = await (await getSupabase()).from('blog_posts').upsert([post]).select().single();
    if (error) throw error;
    return data;
  },
  deleteBlogPost: async (id: string): Promise<void> => {
    const { error } = await (await getSupabase()).from('blog_posts').delete().eq('id', id);
    if (error) throw error;
  },
  incrementBlogViews: async (id: string) => {
    await (await getSupabase()).rpc('increment_blog_views', { row_id: id });
  },

  // Gallery
  getGalleryImages: async (): Promise<GalleryImage[]> => {
    const { data, error } = await (await getSupabase()).from('gallery_images').select('*').order('created_at', { ascending: false });
    if (error) throw error;
    return data;
  },
  saveGalleryImage: async (image: Partial<GalleryImage>): Promise<GalleryImage> => {
    const { data, error } = await (await getSupabase()).from('gallery_images').upsert([image]).select().single();
    if (error) throw error;
    return data;
  },
  deleteGalleryImage: async (id: string): Promise<void> => {
    const { error } = await (await getSupabase()).from('gallery_images').delete().eq('id', id);
    if (error) throw error;
  }
};
