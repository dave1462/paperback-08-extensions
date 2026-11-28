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

// natomanga.com is the modern-layout MangaBox (manganato family): listings and
// details are scraped, the chapter list comes from a JSON API. The site now sits
// behind a Cloudflare challenge, so the source declares CLOUDFLARE_BYPASS_REQUIRED
// and does NOT force a custom User-Agent -- the stored cf_clearance cookie is tied
// to the UA that solved the challenge in Paperback's WebView, so requests must use
// that same (app-default) UA or Cloudflare rejects them.
const BASE = 'https://www.natomanga.com'

export const NatoMangaInfo: SourceInfo = {
    version: '1.0.3',
    name: 'NatoManga',
    icon: 'icon.png',
    author: 'dave',
    description: 'English manga from natomanga.com.',
    contentRating: ContentRating.MATURE,
    websiteBaseURL: BASE,
    language: 'English',
    sourceTags: [],
    intents: SourceIntents.HOMEPAGE_SECTIONS | SourceIntents.MANGA_CHAPTERS | SourceIntents.SETTINGS_UI | SourceIntents.CLOUDFLARE_BYPASS_REQUIRED,
}

class MainInterceptor implements SourceInterceptor {
    async interceptRequest(request: Request): Promise<Request> {
        request.headers = { ...(request.headers ?? {}), 'Referer': `${BASE}/` }
        return request
    }
    async interceptResponse(response: Response): Promise<Response> {
        return response
    }
}

interface ApiChapter { chapter_name?: string, chapter_slug?: string, chapter_num?: number, updated_at?: string }
interface ApiResponse { success?: boolean, data?: { chapters?: ApiChapter[] } }

export class NatoManga extends Source {
    requestManager = App.createRequestManager({
        requestsPerSecond: 4,
        requestTimeout: 20000,
        interceptor: new MainInterceptor(),
    })

    override async getCloudflareBypassRequestAsync(): Promise<Request> {
        return App.createRequest({ url: BASE, method: 'GET' })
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

    override getMangaShareUrl(mangaId: string): string {
        return mangaId
    }

    private absolute(href: string): string {
        if (!href) return ''
        if (href.startsWith('http')) return href
        return href.startsWith('/') ? `${BASE}${href}` : `${BASE}/${href}`
    }

    private slugOf(mangaId: string): string {
        return mangaId.replace(/\/$/, '').split('/manga/').pop()?.split('/')[0] ?? ''
    }

    private async fetchDoc(url: string): Promise<CheerioAPI> {
        const response = await this.requestManager.schedule(App.createRequest({ url, method: 'GET' }), 2)
        return this.cheerio.load(response.data ?? '')
    }

    private parseList($: CheerioAPI): PartialSourceManga[] {
        const tiles: PartialSourceManga[] = []
        for (const el of $('div.grid > div.group').toArray()) {
            const a = $('h3 a', el).first()
            const href = a.attr('href') ?? ''
            if (!href) continue
            tiles.push(App.createPartialSourceManga({
                mangaId: this.absolute(href),
                title: a.text().trim(),
                image: $('img', el).first().attr('src') ?? '',
            }))
        }
        return tiles
    }

    private hasNext($: CheerioAPI): boolean {
        return $('nav[aria-label="Pagination"] a:contains("Next")').length > 0
    }

    override async getHomePageSections(sectionCallback: (section: HomeSection) => void): Promise<void> {
        const sections = [
            { id: 'hot', title: 'Hot Manga', path: 'manga-list/hot-manga' },
            { id: 'latest', title: 'Latest Updates', path: 'manga-list/latest-manga' },
        ]
        for (const s of sections) {
            const section = App.createHomeSection({
                id: s.id, title: s.title, type: HomeSectionType.singleRowNormal, containsMoreItems: true,
            })
            sectionCallback(section)
            section.items = this.parseList(await this.fetchDoc(`${BASE}/${s.path}?page=1`))
            sectionCallback(section)
        }
    }

    override async getViewMoreItems(homepageSectionId: string, metadata: { page?: number } | undefined): Promise<PagedResults> {
        const page = metadata?.page ?? 1
        const path = homepageSectionId === 'latest' ? 'manga-list/latest-manga' : 'manga-list/hot-manga'
        const $ = await this.fetchDoc(`${BASE}/${path}?page=${page}`)
        return App.createPagedResults({ results: this.parseList($), metadata: this.hasNext($) ? { page: page + 1 } : undefined })
    }

    async getSearchResults(query: SearchRequest, metadata: { page?: number } | undefined): Promise<PagedResults> {
        const page = metadata?.page ?? 1
        const q = encodeURIComponent((query.title ?? '').trim())
        const $ = await this.fetchDoc(`${BASE}/search?q=${q}&page=${page}`)
        return App.createPagedResults({ results: this.parseList($), metadata: this.hasNext($) ? { page: page + 1 } : undefined })
    }

    async getMangaDetails(mangaId: string): Promise<SourceManga> {
        const $ = await this.fetchDoc(mangaId)
        const main = $('div.relative.overflow-hidden:has(h1)').first()

        const labelValue = (label: string): string => {
            for (const el of $('aside span').toArray()) {
                if ($(el).text().trim().toLowerCase().startsWith(label.toLowerCase())) {
                    return $(el).next('span').text().trim()
                }
            }
            return ''
        }
        const statusText = labelValue('Status').toLowerCase()
        const status = statusText.includes('ongoing') ? 'Ongoing'
            : statusText.includes('completed') ? 'Completed' : 'Unknown'

        return App.createSourceManga({
            id: mangaId,
            mangaInfo: App.createMangaInfo({
                titles: [main.find('h1, h2').first().text().trim() || $('h1').first().text().trim()],
                image: this.absolute($('div.relative.overflow-hidden:has(h1) img').first().attr('src') ?? ''),
                desc: $('div.prose-summary').first().text().trim() || 'No synopsis.',
                status,
                author: labelValue('Author'),
                artist: '',
                tags: [App.createTagSection({
                    id: 'genres',
                    label: 'Genres',
                    tags: $('a[href^="/genre/"]').toArray().map((e) => {
                        const t = $(e).text().trim()
                        return App.createTag({ id: t.toLowerCase().replace(/\s+/g, '-'), label: t })
                    }).filter((t) => t.label.length > 0),
                })],
            }),
        })
    }

    async getChapters(mangaId: string): Promise<Chapter[]> {
        const slug = this.slugOf(mangaId)
        const request = App.createRequest({
            url: `${BASE}/api/manga/${slug}/chapters?limit=-1`,
            method: 'GET',
            headers: { 'X-Requested-With': 'XMLHttpRequest', 'Referer': mangaId },
        })
        const response = await this.requestManager.schedule(request, 2)
        const api = JSON.parse(response.data ?? '{}') as ApiResponse
        if (!api.success || !api.data?.chapters) return []

        return api.data.chapters.flatMap((c) => {
            if (!c.chapter_slug) return []
            return [App.createChapter({
                id: `${BASE}/manga/${slug}/${c.chapter_slug}`,
                chapNum: c.chapter_num ?? 0,
                name: c.chapter_name ?? 'Chapter',
                time: c.updated_at ? new Date(c.updated_at) : new Date(),
                langCode: 'en',
            })]
        })
    }

    async getChapterDetails(mangaId: string, chapterId: string): Promise<ChapterDetails> {
        const $ = await this.fetchDoc(chapterId)
        const pages: string[] = []
        for (const el of $('div[data-page] > img').toArray()) {
            const src = $(el).attr('src') || $(el).attr('data-src') || ''
            if (src) pages.push(this.absolute(src))
        }
        return App.createChapterDetails({ id: chapterId, mangaId, pages })
    }
}
