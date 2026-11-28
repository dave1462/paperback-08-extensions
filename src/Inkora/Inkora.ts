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

// Inkora (inkora.spacely.tech) is a clean JSON API — no HTML scraping needed.
const BASE = 'https://inkora.spacely.tech'
const API = 'https://api.spacely.tech/manhwa/index'
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15'

export const InkoraInfo: SourceInfo = {
    version: '1.0.2',
    name: 'Inkora',
    icon: 'icon.png',
    author: 'dave',
    description: 'Manhwa/manga from inkora.spacely.tech.',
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
            'X-Requested-With': 'XMLHttpRequest',
        }
        return request
    }
    async interceptResponse(response: Response): Promise<Response> {
        return response
    }
}

interface MangaDto { id: string, title: string, image?: string }
interface MangaListDto { results: MangaDto[], hasNextPage: boolean }
interface ChapterDto { id: string, title?: string, chapterNumber?: number, releaseDate?: string, scanGroup?: { name?: string }, versions?: ChapterDto[] }
interface InfoDto {
    id: string, title: string, altTitles?: string[], image?: string, description?: string,
    genres?: string[], status?: string, type?: string, authors?: string[], artists?: string[], chapters?: ChapterDto[]
}
interface PageListDto { pages: { page: number, img: string }[] }

export class Inkora extends Source {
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
        return `${BASE}/title/${mangaId}`
    }

    private async getJson<T>(url: string): Promise<T> {
        const response = await this.requestManager.schedule(App.createRequest({ url, method: 'GET' }), 2)
        return JSON.parse(response.data ?? '{}') as T
    }

    private tilesFrom(list: MangaListDto): PartialSourceManga[] {
        return (list.results ?? []).map((m) => App.createPartialSourceManga({
            mangaId: m.id,
            title: m.title,
            image: m.image ?? '',
        }))
    }

    override async getHomePageSections(sectionCallback: (section: HomeSection) => void): Promise<void> {
        const sections = [
            { id: 'popular', title: 'Popular', url: `${API}/advanced-search?page=1&per_page=24&sort=follows&order=desc` },
            { id: 'latest', title: 'Latest Updates', url: `${API}/latest?page=1` },
        ]
        for (const s of sections) {
            const section = App.createHomeSection({
                id: s.id, title: s.title, type: HomeSectionType.singleRowNormal, containsMoreItems: true,
            })
            sectionCallback(section)
            section.items = this.tilesFrom(await this.getJson<MangaListDto>(s.url))
            sectionCallback(section)
        }
    }

    override async getViewMoreItems(homepageSectionId: string, metadata: { page?: number } | undefined): Promise<PagedResults> {
        const page = metadata?.page ?? 1
        const url = homepageSectionId === 'latest'
            ? `${API}/latest?page=${page}`
            : `${API}/advanced-search?page=${page}&per_page=24&sort=follows&order=desc`
        const list = await this.getJson<MangaListDto>(url)
        return App.createPagedResults({ results: this.tilesFrom(list), metadata: list.hasNextPage ? { page: page + 1 } : undefined })
    }

    async getSearchResults(query: SearchRequest, metadata: { page?: number } | undefined): Promise<PagedResults> {
        const page = metadata?.page ?? 1
        const q = encodeURIComponent((query.title ?? '').trim())
        const url = `${API}/advanced-search?page=${page}&per_page=24&q=${q}&sort=follows&order=desc`
        const list = await this.getJson<MangaListDto>(url)
        return App.createPagedResults({ results: this.tilesFrom(list), metadata: list.hasNextPage ? { page: page + 1 } : undefined })
    }

    async getMangaDetails(mangaId: string): Promise<SourceManga> {
        const info = await this.getJson<InfoDto>(`${API}/info/${mangaId}`)
        const status = ((): string => {
            switch (info.status) {
                case 'releasing': case 'ongoing': return 'Ongoing'
                case 'finished': case 'completed': return 'Completed'
                case 'on_hiatus': case 'hiatus': return 'Hiatus'
                case 'discontinued': case 'cancelled': return 'Cancelled'
                default: return 'Unknown'
            }
        })()
        const genreTags = [...(info.type ? [info.type] : []), ...(info.genres ?? []).map((g) => g.replace(/_/g, ' '))]
        return App.createSourceManga({
            id: mangaId,
            mangaInfo: App.createMangaInfo({
                titles: [info.title, ...(info.altTitles ?? []).filter((t) => t !== info.title)],
                image: info.image ?? '',
                desc: info.description ?? 'No synopsis.',
                status,
                author: (info.authors ?? []).join(', '),
                artist: (info.artists ?? []).join(', '),
                tags: [App.createTagSection({
                    id: 'genres',
                    label: 'Genres',
                    tags: genreTags.filter((t, i, a) => a.indexOf(t) === i).map((t) =>
                        App.createTag({ id: t.toLowerCase().replace(/\s+/g, '-'), label: t })),
                })],
            }),
        })
    }

    async getChapters(mangaId: string): Promise<Chapter[]> {
        const info = await this.getJson<InfoDto>(`${API}/info/${mangaId}`)
        const seen = new Set<string>()
        const flat: ChapterDto[] = []
        for (const c of info.chapters ?? []) {
            for (const v of [c, ...(c.versions ?? [])]) {
                if (!seen.has(v.id)) { seen.add(v.id); flat.push(v) }
            }
        }
        return flat.map((c) => App.createChapter({
            id: c.id,
            chapNum: c.chapterNumber ?? 0,
            name: c.title?.trim() || `Chapter ${String(c.chapterNumber ?? '').replace(/\.0$/, '')}`,
            time: c.releaseDate ? new Date(c.releaseDate) : new Date(),
            group: c.scanGroup?.name,
            langCode: 'en',
        }))
    }

    async getChapterDetails(mangaId: string, chapterId: string): Promise<ChapterDetails> {
        const data = await this.getJson<PageListDto>(`${API}/read/${chapterId}`)
        const pages = (data.pages ?? []).slice().sort((a, b) => a.page - b.page).map((p) => p.img)
        return App.createChapterDetails({ id: chapterId, mangaId, pages })
    }
}
