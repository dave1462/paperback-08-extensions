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

// comizy.io is a Next.js site that server-side-renders its content, so a plain
// HTTP + cheerio scrape works for home, details, chapters and the reader.
// (Title search is behind an obfuscated JSON API on api.comizy.io that isn't
// pinned down yet — getSearchResults currently filters the home grid. TODO.)

const BASE = 'https://comizy.io'
const API = 'https://api.comizy.io'
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15'
const LIMIT = 30

interface ApiItem { url?: string, name?: string, cover?: string }
interface ApiResponse { success?: boolean, data?: { items?: ApiItem[] } }

export const ComizyInfo: SourceInfo = {
    version: '1.1.2',
    name: 'Comizy',
    icon: 'icon.png',
    author: 'dave',
    description: 'Manga/manhwa/manhua from comizy.io.',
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

export class Comizy extends Source {
    requestManager = App.createRequestManager({
        requestsPerSecond: 4,
        requestTimeout: 20000,
        interceptor: new MainInterceptor(),
    })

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

    override getMangaShareUrl(mangaId: string): string {
        return mangaId
    }

    private absolute(href: string): string {
        if (!href) return ''
        if (href.startsWith('http')) return href
        return href.startsWith('/') ? `${BASE}${href}` : `${BASE}/${href}`
    }

    private async fetchDoc(url: string): Promise<CheerioAPI> {
        const request = App.createRequest({ url, method: 'GET' })
        const response = await this.requestManager.schedule(request, 2)
        return this.cheerio.load(response.data ?? '')
    }

    // api.comizy.io/titles/search powers both popular (top_views) and search (q).
    private async apiTiles(url: string): Promise<{ tiles: PartialSourceManga[], hasNext: boolean }> {
        const response = await this.requestManager.schedule(App.createRequest({ url, method: 'GET' }), 2)
        const json = JSON.parse(response.data ?? '{}') as ApiResponse
        const items = json.data?.items ?? []
        const tiles = items
            .filter((i) => i.url)
            .map((i) => App.createPartialSourceManga({
                mangaId: this.absolute(i.url ?? ''),
                title: i.name ?? '',
                image: i.cover ?? '',
            }))
        return { tiles, hasNext: items.length >= LIMIT }
    }

    override async getHomePageSections(sectionCallback: (section: HomeSection) => void): Promise<void> {
        const sections = [
            { id: 'day', title: 'Popular Today', period: 'day' },
            { id: 'week', title: 'Popular This Week', period: 'week' },
        ]
        for (const s of sections) {
            const section = App.createHomeSection({
                id: s.id, title: s.title, type: HomeSectionType.singleRowNormal, containsMoreItems: true,
            })
            sectionCallback(section)
            const { tiles } = await this.apiTiles(`${API}/titles/search?top_views=${s.period}&limit=${LIMIT}&page=1`)
            section.items = tiles
            sectionCallback(section)
        }
    }

    override async getViewMoreItems(homepageSectionId: string, metadata: { page?: number } | undefined): Promise<PagedResults> {
        const page = metadata?.page ?? 1
        const period = homepageSectionId === 'week' ? 'week' : 'day'
        const { tiles, hasNext } = await this.apiTiles(`${API}/titles/search?top_views=${period}&limit=${LIMIT}&page=${page}`)
        return App.createPagedResults({ results: tiles, metadata: hasNext ? { page: page + 1 } : undefined })
    }

    async getSearchResults(query: SearchRequest, metadata: { page?: number } | undefined): Promise<PagedResults> {
        const page = metadata?.page ?? 1
        const q = encodeURIComponent((query.title ?? '').trim())
        const { tiles, hasNext } = await this.apiTiles(`${API}/titles/search?q=${q}&limit=${LIMIT}&page=${page}`)
        return App.createPagedResults({ results: tiles, metadata: hasNext ? { page: page + 1 } : undefined })
    }

    async getMangaDetails(mangaId: string): Promise<SourceManga> {
        const $ = await this.fetchDoc(mangaId)
        const cover = $('img[src*="/covers/"]').first()
        return App.createSourceManga({
            id: mangaId,
            mangaInfo: App.createMangaInfo({
                titles: [$('h1').first().text().trim()],
                image: this.absolute(cover.attr('src') || cover.attr('data-src') || ''),
                desc: ($('meta[property="og:description"]').attr('content')
                    ?? $('p').filter((_, e) => $(e).text().trim().length > 60).first().text()
                    ?? '').trim() || 'No synopsis.',
                status: 'Unknown',
                tags: [App.createTagSection({
                    id: 'genres',
                    label: 'Genres',
                    tags: $('a[href*="/genres/"]').toArray()
                        .map((e) => $(e).text().trim())
                        .filter((t) => t && t.toLowerCase() !== 'genres')
                        .filter((t, i, arr) => arr.indexOf(t) === i)
                        .map((t) => App.createTag({ id: t.toLowerCase().replace(/\s+/g, '-'), label: t })),
                })],
            }),
        })
    }

    async getChapters(mangaId: string): Promise<Chapter[]> {
        const $ = await this.fetchDoc(mangaId)
        const seen = new Set<string>()
        const chapters: Chapter[] = []
        for (const el of $('a[href*="/chapter-"]').toArray()) {
            const href = $(el).attr('href') ?? ''
            const num = /\/chapter-(\d+(?:\.\d+)?)/.exec(href)?.[1]
            if (!href || !num || seen.has(href)) continue
            seen.add(href)
            chapters.push(App.createChapter({
                id: this.absolute(href),
                chapNum: Number(num),
                name: `Chapter ${num}`,
                time: new Date(),
                langCode: 'en',
            }))
        }
        return chapters
    }

    async getChapterDetails(mangaId: string, chapterId: string): Promise<ChapterDetails> {
        const $ = await this.fetchDoc(chapterId)
        const pages: string[] = []
        for (const el of $('.reader-content-area img').toArray()) {
            const src = $(el).attr('src') || $(el).attr('data-src') || ''
            if (/cmzcdn/i.test(src)) pages.push(this.absolute(src))
        }
        return App.createChapterDetails({ id: chapterId, mangaId, pages })
    }
}
