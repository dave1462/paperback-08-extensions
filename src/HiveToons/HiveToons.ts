import {
    Chapter,
    ChapterDetails,
    ContentRating,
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

// hivetoons.org: list/search via its JSON API, detail + chapters + reader are
// server-rendered so they're scraped.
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
    version: '1.0.1',
    name: 'HiveToons',
    icon: 'icon.png',
    author: 'dave',
    description: 'Manhwa/manga/manhua from hivetoons.org.',
    contentRating: ContentRating.MATURE,
    websiteBaseURL: BASE,
    language: 'English',
    sourceTags: [],
    intents: SourceIntents.HOMEPAGE_SECTIONS | SourceIntents.MANGA_CHAPTERS,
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

    async getMangaDetails(mangaId: string): Promise<SourceManga> {
        const [res, $] = await Promise.all([
            this.getJson<QueryResponse>(`${API}/query?slug=${mangaId}&view=detail`),
            this.fetchDoc(`${BASE}/series/${mangaId}`),
        ])
        const post = (res.posts ?? [])[0]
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

        return App.createSourceManga({
            id: mangaId,
            mangaInfo: App.createMangaInfo({
                titles: [post?.postTitle ?? $('h1').first().text().trim()],
                image: post?.featuredImage ?? $('meta[property="og:image"]').attr('content') ?? '',
                desc: $('meta[property="og:description"]').attr('content')?.trim() || 'No synopsis.',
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

    async getChapters(mangaId: string): Promise<Chapter[]> {
        const $ = await this.fetchDoc(`${BASE}/series/${mangaId}`)
        const seen = new Set<string>()
        const chapters: Chapter[] = []
        for (const el of $('a[href*="/chapter-"]').toArray()) {
            const href = $(el).attr('href') ?? ''
            const numPart = /\/chapter-([\d-]+)(?:[/?#]|$)/.exec(href)?.[1]
            if (!numPart || seen.has(href)) continue
            seen.add(href)
            const num = numPart.replace(/-/g, '.')
            chapters.push(App.createChapter({
                id: href.startsWith('http') ? href : `${BASE}${href}`,
                chapNum: Number(num) || 0,
                name: `Chapter ${num}`,
                time: parseRelative($(el).text()),
                langCode: 'en',
            }))
        }
        return chapters
    }

    async getChapterDetails(mangaId: string, chapterId: string): Promise<ChapterDetails> {
        const $ = await this.fetchDoc(chapterId)
        const pages: string[] = []
        for (const el of $('div.image-container img, img.object-contain').toArray()) {
            const src = $(el).attr('src') || $(el).attr('data-src') || ''
            if (/\/upload\/series\//i.test(src) && /\/chapter/i.test(src)) pages.push(src)
        }
        return App.createChapterDetails({ id: chapterId, mangaId, pages })
    }
}
