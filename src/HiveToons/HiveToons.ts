import {
    Chapter,
    ChapterDetails,
    ContentRating,
    DUILink,
    DUISection,
    HomeSection,
    HomeSectionType,
    PagedResults,
    Request,
    Response,
    SearchRequest,
    Source,
    SourceInfo,
    SourceInterceptor,
    SourceIntents,
    SourceManga,
    PartialSourceManga,
} from '@paperback/types'
import { CheerioAPI } from 'cheerio'

// hivetoons.org: list/search come from its JSON API (/api/query?view=archive).
// Series detail + the chapter list + the reader are server-rendered, so those
// are scraped from the site itself. The archive API's slug/detail views are
// unreliable (they ignore the slug and fall back to the full archive list),
// so detail metadata is matched out of a search instead.
const BASE = 'https://hivetoons.org'
const API = 'https://api.hivetoons.org/api'
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15'
const PER_PAGE = 30

function parseRelative(text: string): Date {
    const m = /(\d+)\s*(second|minute|hour|day|week|month|year)/i.exec(text)
    if (!m) return new Date()
    const n = Number(m[1])
    const unit = (m[2] ?? '').toLowerCase()
    const ms: Record<string, number> = {
        second: 1e3, minute: 6e4, hour: 36e5, day: 864e5,
        week: 6048e5, month: 2592e6, year: 31536e6,
    }
    return new Date(Date.now() - n * (ms[unit] ?? 0))
}

export const HiveToonsInfo: SourceInfo = {
    version: '1.0.2',
    name: 'HiveToons',
    icon: 'icon.png',
    author: 'dave',
    description: 'Manhwa/manga/manhua from hivetoons.org.',
    contentRating: ContentRating.MATURE,
    websiteBaseURL: BASE,
    language: 'English',
    sourceTags: [],
    intents: SourceIntents.HOMEPAGE_SECTIONS | SourceIntents.MANGA_CHAPTERS | SourceIntents.SETTINGS_UI,
}

class MainInterceptor implements SourceInterceptor {
    async interceptRequest(request: Request): Promise<Request> {
        request.headers = { ...(request.headers ?? {}), 'Referer': `${BASE}/`, 'User-Agent': UA }
        return request
    }
    async interceptResponse(response: Response): Promise<Response> {
        return response
    }
}

interface Genre { name?: string }
interface Post { slug: string, postTitle?: string, featuredImage?: string, seriesStatus?: string, seriesType?: string, genres?: Genre[] }
interface QueryResponse { posts?: Post[], totalCount?: number }

export class HiveToons extends Source {
    requestManager = App.createRequestManager({
        requestsPerSecond: 4,
        requestTimeout: 20000,
        interceptor: new MainInterceptor(),
    })

    override getMangaShareUrl(mangaId: string): string {
        return `${BASE}/series/${mangaId}`
    }

    override async getSourceMenu(): Promise<DUISection> {
        return App.createDUISection({
            id: 'about',
            header: 'About',
            isHidden: false,
            rows: async (): Promise<DUILink[]> => [
                App.createDUILink({ id: 'website', label: 'Visit Website', value: BASE }),
            ],
        })
    }

    private async getJson<T>(url: string): Promise<T> {
        const response = await this.requestManager.schedule(App.createRequest({ url, method: 'GET' }), 2)
        return JSON.parse(response.data ?? '{}') as T
    }

    private async fetchDoc(url: string): Promise<CheerioAPI> {
        const response = await this.requestManager.schedule(App.createRequest({ url, method: 'GET' }), 2)
        return this.cheerio.load(response.data ?? '')
    }

    private tilesFrom(posts: Post[]): PartialSourceManga[] {
        return posts.map((p) => App.createPartialSourceManga({
            mangaId: p.slug,
            title: p.postTitle ?? p.slug,
            image: p.featuredImage ?? '',
        }))
    }

    private queryUrl(page: number, orderBy: string, searchTerm?: string): string {
        const q = searchTerm ? `&searchTerm=${encodeURIComponent(searchTerm)}` : ''
        return `${API}/query?page=${page}&perPage=${PER_PAGE}&view=archive&orderBy=${orderBy}&orderDirection=desc${q}`
    }

    override async getHomePageSections(sectionCallback: (section: HomeSection) => void): Promise<void> {
        const sections = [
            { id: 'latest', title: 'Latest Updates', orderBy: 'lastChapterAddedAt' },
            { id: 'popular', title: 'Popular', orderBy: 'totalViews' },
        ]
        for (const s of sections) {
            const section = App.createHomeSection({
                id: s.id, title: s.title, type: HomeSectionType.singleRowNormal, containsMoreItems: true,
            })
            sectionCallback(section)
            const res = await this.getJson<QueryResponse>(this.queryUrl(1, s.orderBy))
            section.items = this.tilesFrom(res.posts ?? [])
            sectionCallback(section)
        }
    }

    override async getViewMoreItems(homepageSectionId: string, metadata: { page?: number } | undefined): Promise<PagedResults> {
        const page = metadata?.page ?? 1
        const orderBy = homepageSectionId === 'popular' ? 'totalViews' : 'lastChapterAddedAt'
        const res = await this.getJson<QueryResponse>(this.queryUrl(page, orderBy))
        const hasNext = page * PER_PAGE < (res.totalCount ?? 0)
        return App.createPagedResults({ results: this.tilesFrom(res.posts ?? []), metadata: hasNext ? { page: page + 1 } : undefined })
    }

    async getSearchResults(query: SearchRequest, metadata: { page?: number } | undefined): Promise<PagedResults> {
        const page = metadata?.page ?? 1
        const res = await this.getJson<QueryResponse>(this.queryUrl(page, 'lastChapterAddedAt', (query.title ?? '').trim()))
        const hasNext = page * PER_PAGE < (res.totalCount ?? 0)
        return App.createPagedResults({ results: this.tilesFrom(res.posts ?? []), metadata: hasNext ? { page: page + 1 } : undefined })
    }

    // The archive API ignores slug/detail views, so match the exact post out of a
    // search by the slug's words, and fall back to the server-rendered page.
    async getMangaDetails(mangaId: string): Promise<SourceManga> {
        const searchTerm = mangaId.replace(/-/g, ' ')
        const [res, $] = await Promise.all([
            this.getJson<QueryResponse>(this.queryUrl(1, 'lastChapterAddedAt', searchTerm)),
            this.fetchDoc(`${BASE}/series/${mangaId}`),
        ])
        const post = (res.posts ?? []).find((p) => p.slug === mangaId)

        const status = ((): string => {
            switch ((post?.seriesStatus ?? '').toUpperCase()) {
                case 'ONGOING': return 'Ongoing'
                case 'COMPLETED': return 'Completed'
                case 'HIATUS': return 'Hiatus'
                case 'CANCELLED': case 'DROPPED': return 'Cancelled'
                default: return 'Unknown'
            }
        })()
        const genres = (post?.genres ?? []).map((g) => g.name).filter((n): n is string => !!n)
        if (post?.seriesType) genres.unshift(post.seriesType)

        const title = post?.postTitle
            ?? $('meta[property="og:title"]').attr('content')?.trim()
            ?? $('h1').first().text().trim()
            ?? mangaId
        const image = post?.featuredImage
            ?? $('meta[property="og:image"]').attr('content')
            ?? ''
        const desc = $('meta[property="og:description"]').attr('content')?.trim() || 'No synopsis.'

        return App.createSourceManga({
            id: mangaId,
            mangaInfo: App.createMangaInfo({
                titles: [title],
                image,
                desc,
                status,
                tags: [App.createTagSection({
                    id: 'genres',
                    label: 'Genres',
                    tags: genres.filter((t, i, a) => a.indexOf(t) === i).map((t) =>
                        App.createTag({ id: t.toLowerCase().replace(/\s+/g, '-'), label: t })),
                })],
            }),
        })
    }

    // The full chapter list is embedded in the series page as a Vite SSR data
    // island (unquoted keys), NOT as rendered links -- only ~25 render in the DOM
    // (the rest sit behind a client-side "Show All"). Parse the island directly so
    // long series return every chapter with its real release date. Fall back to
    // slug-scoped anchors if the island shape ever changes (also keeps the
    // "Similar Series" shelf from injecting other titles' chapters).
    async getChapters(mangaId: string): Promise<Chapter[]> {
        const response = await this.requestManager.schedule(
            App.createRequest({ url: `${BASE}/series/${mangaId}`, method: 'GET' }), 2)
        const html = response.data ?? ''

        const chapters: Chapter[] = []
        const seen = new Set<string>()
        const re = /slug:"(chapter-[\d_]+)",number:([\d.]+),title:"((?:[^"\\]|\\.)*)",[^}]*?createdAt:"([^"]+)"/g
        let m: RegExpExecArray | null
        while ((m = re.exec(html)) !== null) {
            const slug = m[1] ?? ''
            if (!slug || seen.has(slug)) continue
            seen.add(slug)
            const num = Number(m[2])
            const title = (m[3] ?? '').replace(/\\"/g, '"').replace(/\\\\/g, '\\').trim()
            const date = new Date(m[4] ?? '')
            chapters.push(App.createChapter({
                id: `${BASE}/series/${mangaId}/${slug}`,
                chapNum: isNaN(num) ? 0 : num,
                name: title || `Chapter ${slug.replace('chapter-', '')}`,
                time: isNaN(date.getTime()) ? new Date() : date,
                langCode: 'en',
            }))
        }

        if (chapters.length === 0) {
            const $ = this.cheerio.load(html)
            const prefix = `/series/${mangaId}/chapter-`
            for (const el of $('a[href*="/chapter-"]').toArray()) {
                let href = $(el).attr('href') ?? ''
                if (href.startsWith(BASE)) href = href.slice(BASE.length)
                if (!href.startsWith(prefix) || seen.has(href)) continue
                seen.add(href)
                const slugPart = href.slice(`/series/${mangaId}/`.length).split(/[/?#]/)[0] ?? ''
                const numRaw = slugPart.replace(/^chapter-/, '').replace(/_/g, '.')
                const num = Number(numRaw)
                chapters.push(App.createChapter({
                    id: `${BASE}${href}`,
                    chapNum: isNaN(num) ? 0 : num,
                    name: `Chapter ${numRaw}`,
                    time: parseRelative($(el).text()),
                    langCode: 'en',
                }))
            }
        }
        return chapters
    }

    // Reader pages are server-rendered; page images live at
    // storage.hivetoon.com/public/upload/series/<slug>/<uuid>/page-XXXX.jpg
    // (the cover sits under /upload/series/featured/ and has no /page- segment).
    async getChapterDetails(mangaId: string, chapterId: string): Promise<ChapterDetails> {
        const $ = await this.fetchDoc(chapterId)
        const pages: string[] = []
        const seen = new Set<string>()
        for (const el of $('img').toArray()) {
            const src = $(el).attr('src')
                || $(el).attr('data-src')
                || ($(el).attr('srcset') ?? '').split(/\s+/)[0]
                || ''
            if (/\/upload\/series\//i.test(src) && /\/page-/i.test(src) && !seen.has(src)) {
                seen.add(src)
                pages.push(src)
            }
        }
        return App.createChapterDetails({ id: chapterId, mangaId, pages })
    }
}
