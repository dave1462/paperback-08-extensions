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

const BASE = 'https://www.mgeko.cc'
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15'

const MONTHS: Record<string, number> = {
    january: 0, february: 1, march: 2, april: 3, may: 4, june: 5,
    july: 6, august: 7, september: 8, october: 9, november: 10, december: 11,
    jan: 0, feb: 1, mar: 2, apr: 3, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11,
}

// mgeko's datetime attribute is AP-style, e.g. "Nov. 24, 2026, 3:15 p.m." —
// JS Date can't parse the "p.m." form, so parse it by hand.
function parseMgekoDate(raw: string | undefined): Date {
    if (!raw) return new Date()
    const s = raw.replace(/\./g, '').trim().toLowerCase()
    const m = /([a-z]+)\s+(\d{1,2}),\s*(\d{4})(?:,\s*(\d{1,2})(?::(\d{2}))?\s*([ap]m))?/.exec(s)
    if (!m) {
        const d = new Date(raw)
        return isNaN(d.getTime()) ? new Date() : d
    }
    const month = MONTHS[m[1] ?? '']
    if (month === undefined) return new Date()
    let hour = m[4] ? Number(m[4]) : 0
    if (m[6] === 'pm' && hour < 12) hour += 12
    if (m[6] === 'am' && hour === 12) hour = 0
    return new Date(Number(m[3]), month, Number(m[2]), hour, m[5] ? Number(m[5]) : 0)
}

export const MangaGekoInfo: SourceInfo = {
    version: '1.0.3',
    name: 'MangaGeko',
    icon: 'icon.png',
    author: 'dave',
    description: 'English manga/manhwa/manhua from mgeko.cc.',
    contentRating: ContentRating.MATURE,
    websiteBaseURL: BASE,
    language: 'English',
    sourceTags: [],
    intents: SourceIntents.HOMEPAGE_SECTIONS | SourceIntents.MANGA_CHAPTERS | SourceIntents.SETTINGS_UI,
}

class MainInterceptor implements SourceInterceptor {
    async interceptRequest(request: Request): Promise<Request> {
        request.headers = {
            ...(request.headers ?? {}),
            'Referer': `${BASE}/`,
            'User-Agent': UA,
        }
        return request
    }
    async interceptResponse(response: Response): Promise<Response> {
        return response
    }
}

export class MangaGeko extends Source {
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

    private async fetchDoc(url: string, xhr = false): Promise<CheerioAPI> {
        const headers = xhr ? { 'X-Requested-With': 'XMLHttpRequest' } : undefined
        const request = App.createRequest({ url, method: 'GET', headers })
        const response = await this.requestManager.schedule(request, 2)
        return this.cheerio.load(response.data ?? '')
    }

    // Browse endpoint returns JSON { results_html, page, num_pages }
    private async browse(url: string): Promise<{ tiles: PartialSourceManga[], hasNext: boolean }> {
        const request = App.createRequest({ url, method: 'GET', headers: { 'X-Requested-With': 'XMLHttpRequest' } })
        const response = await this.requestManager.schedule(request, 2)
        const json = JSON.parse(response.data ?? '{}') as { results_html?: string, page?: number, num_pages?: number }
        const $ = this.cheerio.load(json.results_html ?? '')
        const tiles: PartialSourceManga[] = []
        for (const el of $('.comic-card').toArray()) {
            const href = $('a', el).first().attr('href') ?? ''
            if (!href) continue
            const img = $('.comic-card__cover img', el).first()
            tiles.push(App.createPartialSourceManga({
                mangaId: this.absolute(href),
                title: $('.comic-card__title a', el).first().text().trim(),
                image: this.absolute(img.attr('data-src') || img.attr('src') || ''),
            }))
        }
        return { tiles, hasNext: (json.page ?? 1) < (json.num_pages ?? 1) }
    }

    override async getHomePageSections(sectionCallback: (section: HomeSection) => void): Promise<void> {
        const sections = [
            { id: 'latest', title: 'Latest Updates', sort: 'latest' },
            { id: 'popular', title: 'Popular (All Time)', sort: 'popular_all_time' },
        ]
        for (const s of sections) {
            const section = App.createHomeSection({
                id: s.id,
                title: s.title,
                type: HomeSectionType.singleRowNormal,
                containsMoreItems: true,
            })
            sectionCallback(section)
            const { tiles } = await this.browse(`${BASE}/browse-comics/data/?page=1&sort=${s.sort}&safe_mode=0`)
            section.items = tiles
            sectionCallback(section)
        }
    }

    override async getViewMoreItems(homepageSectionId: string, metadata: { page?: number } | undefined): Promise<PagedResults> {
        const page = metadata?.page ?? 1
        const sort = homepageSectionId === 'popular' ? 'popular_all_time' : 'latest'
        const { tiles, hasNext } = await this.browse(`${BASE}/browse-comics/data/?page=${page}&sort=${sort}&safe_mode=0`)
        return App.createPagedResults({ results: tiles, metadata: hasNext ? { page: page + 1 } : undefined })
    }

    async getSearchResults(query: SearchRequest, metadata: { page?: number } | undefined): Promise<PagedResults> {
        const page = metadata?.page ?? 1
        const title = (query.title ?? '').trim()
        const $ = await this.fetchDoc(`${BASE}/search/?search=${encodeURIComponent(title)}&results=${page}`)
        const tiles: PartialSourceManga[] = []
        for (const el of $('.novel-item').toArray()) {
            const href = $('a', el).first().attr('href') ?? ''
            if (!href) continue
            const img = $('.novel-cover img', el).first()
            tiles.push(App.createPartialSourceManga({
                mangaId: this.absolute(href),
                title: $('.novel-title', el).first().text().trim(),
                image: this.absolute(img.attr('data-src') || img.attr('src') || ''),
            }))
        }
        const hasNext = $('nav.paging a:contains(Next)').length > 0
        return App.createPagedResults({ results: tiles, metadata: hasNext ? { page: page + 1 } : undefined })
    }

    async getMangaDetails(mangaId: string): Promise<SourceManga> {
        const $ = await this.fetchDoc(mangaId)
        const descRaw = $('.description').text().trim()
        const desc = descRaw.includes('Summary is')
            ? descRaw.substring(descRaw.indexOf('Summary is') + 'Summary is'.length).trim()
            : descRaw
        const status = $('div.header-stats strong.completed').length > 0 ? 'Completed'
            : $('div.header-stats strong.ongoing').length > 0 ? 'Ongoing' : 'Unknown'
        const author = ($('.author a').first().attr('title') ?? '').trim()
        const cover = $('.cover img').first()

        return App.createSourceManga({
            id: mangaId,
            mangaInfo: App.createMangaInfo({
                titles: [$('.novel-title').first().text().trim() || $('h1').first().text().trim()],
                image: this.absolute(cover.attr('data-src') || cover.attr('src') || ''),
                desc: desc || 'No synopsis.',
                status,
                author: author && author.toLowerCase() !== 'updating' ? author : '',
                artist: '',
                tags: [App.createTagSection({
                    id: 'genres',
                    label: 'Genres',
                    tags: $('.categories a[href*=genre]').toArray().map((e) => {
                        const t = $(e).text().trim()
                        return App.createTag({ id: t.toLowerCase(), label: t })
                    }),
                })],
            }),
        })
    }

    async getChapters(mangaId: string): Promise<Chapter[]> {
        const base = mangaId.endsWith('/') ? mangaId : `${mangaId}/`
        const $ = await this.fetchDoc(`${base}all-chapters/`)
        const rows = $('ul.chapter-list > li').toArray()
        const chapters: Chapter[] = []
        rows.forEach((el, idx) => {
            const href = $('a', el).first().attr('href') ?? ''
            if (!href) return
            const raw = $('.chapter-title, .chapter-number', el).first().text().trim().replace(/-eng-li$/, '')
            const datetime = $('.chapter-update', el).first().attr('datetime')
            chapters.push(App.createChapter({
                id: this.absolute(href),
                chapNum: Number(/(\d+(?:\.\d+)?)/.exec(raw)?.[1]) || (rows.length - idx),
                name: `Chapter ${raw}`,
                time: parseMgekoDate(datetime),
                langCode: 'en',
            }))
        })
        return chapters
    }

    async getChapterDetails(mangaId: string, chapterId: string): Promise<ChapterDetails> {
        const $ = await this.fetchDoc(chapterId)
        const pages: string[] = []
        for (const el of $('#chapter-reader img').toArray()) {
            const src = this.absolute($(el).attr('src') || '')
            if (src && !src.includes('credits-mgeko.png')) pages.push(src)
        }
        return App.createChapterDetails({ id: chapterId, mangaId, pages })
    }
}
