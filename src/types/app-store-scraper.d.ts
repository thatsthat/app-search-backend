declare module 'app-store-scraper' {
  export interface AppStoreResult {
    id: number;
    appId: string;
    title: string;
    url: string;
    description: string;
    icon: string;
    primaryGenre: string;
    primaryGenreId: number;
    genres: string[];
    genreIds: string[];
    contentRating: string;
    languages: string[];
    size: string;
    requiredOsVersion: string;
    version: string;
    releaseNotes: string;
    price: number;
    currency: string;
    free: boolean;
    developer: string;
    developerId: number;
    developerUrl: string;
    developerWebsite: string;
    score: number;
    reviews: number;
    currentVersionScore: number;
    currentVersionReviews: number;
    released: string;
    updated: string;
    screenshots: string[];
    ipadScreenshots: string[];
    appletvScreenshots: string[];
    supportedDevices: string[];
  }

  export interface SearchOptions {
    term: string;
    country?: string;
    num?: number;
    page?: number;
    lang?: string;
  }

  export interface AppOptions {
    id?: number;
    appId?: string;
    country?: string;
    lang?: string;
    ratings?: boolean;
  }

  const store: {
    search(opts: SearchOptions): Promise<AppStoreResult[]>;
    app(opts: AppOptions): Promise<AppStoreResult>;
  };

  export default store;
}
