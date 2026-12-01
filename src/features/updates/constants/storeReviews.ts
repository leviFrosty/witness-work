export type StoreReviewQuote = {
  title: string
  body: string
  author: string
  lang: string
}

export const STORE_REVIEWS: readonly StoreReviewQuote[] = [
  {
    title: 'Very user friendly',
    body: "My absolute favorite thing about this app is how everything I need is right there on a single page. It's incredibly simple to use, yet it covers all my bases for keeping track of my time, calls, and studies.",
    author: 'NathanC55',
    lang: 'en',
  },
  {
    title: 'Great app!',
    body: "I love that you can see your calls on the map so you know which one is closer to you. It has so many great features! It's just very complete and well made.",
    author: 'Pioneer 9',
    lang: 'en',
  },
  {
    title: "Tried a BUNCH and it's the best.",
    body: 'This is my favorite app of all service apps I tried. Some free some paid. This has the most logical organization and customization.',
    author: 'jswirly',
    lang: 'en',
  },
  {
    title: "Best I've found",
    body: "This app has every single feature I need without being clunky or overwhelming. It has a nice layout, and it's very useful in the ministry.",
    author: 'heidelcedric',
    lang: 'en',
  },
  {
    title: 'BEST UPDATE!',
    body: 'This app was great at first for finding my calls while in the ministry, now with the new features it can completely replace my call book.',
    author: 'EyesaikRizzle',
    lang: 'en',
  },
  {
    title: 'Excellent Field Service Organizer!',
    body: 'It has helped me to be more people conscious and time sensitive to accomplish my ministry.',
    author: 'Tonya RP',
    lang: 'en',
  },
  {
    title: 'Appreciate your app',
    body: 'A super efficient, easy to use app, I love the encouraging comments, and the address location options, thank you, it makes pioneering so much easier',
    author: 'Wottie Dottie',
    lang: 'en',
  },
  {
    title: 'Simple and Beautiful',
    body: 'It is straightforward and a joy to use.',
    author: 'Sparks1914',
    lang: 'en',
  },
  {
    title: 'Best ministry app',
    body: 'So easy and simple to use, especially for return visits.',
    author: 'Laurence246',
    lang: 'en',
  },
  {
    title: 'TREMENDA APLICACIÓN',
    body: 'Muy buena, útil y sencilla, fácil de aprender a usar!',
    author: 'Luis M.',
    lang: 'es',
  },
  {
    title: 'La meilleure de toutes',
    body: 'Gros merci',
    author: 'Stef Pineault',
    lang: 'fr',
  },
  {
    title: 'Ідеальна програма',
    body: 'Дякую дуже! Все працює чудово',
    author: 'MKLviv',
    lang: 'uk',
  },
]

const baseLanguage = (locale: string): string =>
  locale.toLowerCase().split(/[-_]/)[0] || 'en'

export function selectStoreReviews(locale: string): StoreReviewQuote[] {
  const lang = baseLanguage(locale)
  const matching = STORE_REVIEWS.filter((review) => review.lang === lang)
  if (lang === 'en') return matching
  const english = STORE_REVIEWS.filter((review) => review.lang === 'en')
  return [...matching, ...english]
}
