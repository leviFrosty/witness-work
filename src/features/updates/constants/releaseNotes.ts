import moment from 'moment'
import type { TranslationKey } from '@/lib/locales'
import type { ReleaseAnnounce } from '@/features/updates/lib/evaluateRevealOnLaunch'
import { UPDATE_REVEAL_NAME } from '@/features/updates/constants/updateReveal'

export type ReleaseNote = {
  version: string
  date: Date

  content: string[]

  name?: TranslationKey

  announce?: ReleaseAnnounce
}

export const releaseNotes: ReleaseNote[] = [
  {
    version: '1.52.0',
    date: moment('2026-12-13').toDate(),
    content: ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'],
  },
  {
    version: '1.51.0',
    date: moment('2026-12-07').toDate(),
    content: ['c1', 'c2', 'c3', 'c4'],
  },
  {
    version: '1.50.0',
    date: moment('2026-12-03').toDate(),
    content: ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8'],
  },
  {
    version: '1.49.0',
    date: moment('2026-11-21').toDate(),
    content: ['c1'],
  },
  {
    version: '1.48.0',
    date: moment('2026-11-19').toDate(),
    content: ['c1', 'c2', 'c3', 'c4'],
  },
  {
    version: '1.47.0',
    date: moment('2026-11-15').toDate(),
    content: ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8', 'c9', 'c10'],
  },
  {
    version: '1.46.0',
    date: moment('2026-10-29').toDate(),
    content: ['c1', 'c2', 'c3'],
  },
  {
    version: '1.45.0',
    date: moment('2026-10-24').toDate(),
    content: ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8'],
  },
  {
    version: '1.44.0',
    date: moment('2026-10-10').toDate(),
    name: UPDATE_REVEAL_NAME,
    content: ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7'],
  },
  {
    version: '1.43.0',
    date: moment('2026-09-24').toDate(),
    content: ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'],
  },
  {
    version: '1.42.0',
    date: moment('2026-09-11').toDate(),
    content: ['c1', 'c2', 'c3', 'c4', 'c5'],
  },
  {
    version: '1.41.1',
    date: moment('2026-09-02').toDate(),
    content: ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8', 'c9', 'c10'],
  },
  {
    version: '1.40.0',
    date: moment('2026-06-12').toDate(),
    content: ['c1', 'c2', 'c3', 'c4', 'c6', 'c7'],
  },
  {
    version: '1.38.3',
    date: moment('2026-06-08').toDate(),
    content: ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8'],
  },
  {
    version: '1.38.2',
    date: moment('2026-05-06').toDate(),
    name: 'milestoneReveal_title',
    content: [
      'c1',
      'c2',
      'c3',
      'c4',
      'c5',
      'c6',
      'c7',
      'c8',
      'c9',
      'c10',
      'c11',
      'c12',
      'c13',
      'c14',
      'c15',
      'c16',
      'c17',
      'c18',
    ],
  },
  {
    version: '1.36.0',
    date: moment('2025-09-16').toDate(),
    content: [
      'c1',
      'c2',
      'c3',
      'c4',
      'c5',
      'c7',
      'c8',
      'c9',
      'c10',
      'c11',
      'c12',
      'c13',
      'c14',
      'c15',
      'c16',
    ],
  },
  {
    version: '1.35.0',
    date: moment('2024-10-08').toDate(),
    content: ['c1', 'c2', 'c3'],
  },
  {
    version: '1.34.0',
    date: moment('2024-09-15').toDate(),
    content: ['c1', 'c2'],
  },
  {
    version: '1.33.0',
    date: moment('2024-09-05').toDate(),
    content: ['c1', 'c2', 'c3'],
  },
  {
    version: '1.32.0',
    date: moment('2024-08-29').toDate(),
    content: ['c1', 'c2', 'c5', 'c6'],
  },
  {
    version: '1.31.0',
    date: moment('2024-08-08').toDate(),
    content: ['c4', 'c2', 'c3', 'c1', 'c5', 'c6', 'c7', 'c8', 'c9', 'c10'],
  },
  {
    version: '1.30.0',
    date: moment('2024-08-02').toDate(),
    content: ['c1', 'c2', 'c3', 'c4', 'c7', 'c8', 'c9', 'c10', 'c11'],
  },
  {
    version: '1.29.1',
    date: moment('2024-07-18').toDate(),
    content: ['c1'],
  },
  {
    version: '1.29.0',
    date: moment('2024-07-15').toDate(),
    content: ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'],
  },
  {
    version: '1.28.0',
    date: moment('2024-07-12').toDate(),
    content: ['c1', 'c2', 'c3', 'c4'],
  },
  {
    version: '1.27.0',
    date: moment('2024-05-06').toDate(),
    content: ['c1', 'c2', 'c3', 'c4'],
  },
  {
    version: '1.26.0',
    date: moment('2024-05-01').toDate(),
    content: ['c5', 'c3', 'c2', 'c1', 'c4'],
  },
  {
    version: '1.25.0',
    date: moment('2024-04-20').toDate(),
    content: ['c1', 'c2', 'c5', 'c3', 'c4'],
  },
  {
    version: '1.24.0',
    date: moment('2024-04-17').toDate(),
    content: ['c1', 'c2', 'c3'],
  },
  {
    version: '1.23.0',
    date: moment('2024-03-30').toDate(),
    content: ['c1', 'c2', 'c3', 'c4', 'c5'],
  },
  {
    version: '1.22.1',
    date: moment('2024-03-05').toDate(),
    content: ['c1', 'c2', 'c3', 'c4'],
  },
  {
    version: '1.22.0',
    date: moment('2024-02-14').toDate(),
    content: ['c3', 'c1', 'c2', 'c4'],
  },
  {
    version: '1.21.1',
    date: moment('2024-02-03').toDate(),
    content: ['c1'],
  },
  {
    version: '1.21.0',
    date: moment('2024-02-02').toDate(),
    content: ['c1', 'c2', 'c3', 'c4'],
  },
  {
    version: '1.20.1',
    date: moment('2024-01-24').toDate(),
    content: ['c1', 'c2', 'c3'],
  },
  {
    version: '1.20.0',
    date: moment('2024-01-13').toDate(),
    content: ['c1'],
  },
  {
    version: '1.11.1',
    date: moment('2024-01-12').toDate(),
    content: ['c1', 'c2'],
  },
  {
    version: '1.11.0',
    date: moment('2024-01-09').toDate(),
    content: ['c1', 'c2', 'c3'],
  },
  {
    version: '1.10.0',
    date: moment('2024-01-06').toDate(),
    content: ['c1', 'c2', 'c3'],
  },
  {
    version: '1.9.2',
    date: moment('2024-01-01').toDate(),
    content: ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'],
  },
  {
    version: '1.9.1',
    date: moment('2023-12-24').toDate(),
    content: ['c1'],
  },
  {
    version: '1.9.0',
    date: moment('2023-12-21').toDate(),
    content: ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7'],
  },
  {
    version: '1.8.2',
    date: moment('2023-12-18').toDate(),
    content: ['c1'],
  },
  {
    version: '1.8.1',
    date: moment('2023-12-15').toDate(),
    content: ['c1'],
  },
  {
    version: '1.8.0',
    date: moment('2023-12-14').toDate(),
    content: ['c1', 'c2'],
  },
  {
    version: '1.7.0',
    date: moment('2023-12-11').toDate(),
    content: ['c1'],
  },
  {
    version: '1.6.2',
    date: moment('2023-12-08').toDate(),
    content: ['c1'],
  },
  {
    version: '1.6.1',
    date: moment('2023-12-06').toDate(),
    content: ['c1'],
  },
  {
    version: '1.6.0',
    date: moment('2023-11-15').toDate(),
    content: ['c1', 'c2', 'c3'],
  },
]
