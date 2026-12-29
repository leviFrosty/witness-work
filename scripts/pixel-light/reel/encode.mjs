import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import sharp from 'sharp'
import { output } from './capture.mjs'
import { fps, frameCount } from './scenes.mjs'

function slate({ title, scene, settings }, index, count) {
  const hour = Math.floor(settings.hour)
  const minute = Math.round((settings.hour - hour) * 60)
  const number = (value) => String(value).padStart(2, '0')
  const time = `${number(hour)}:${number(minute)}`
  const details = [
    scene.room.season,
    time,
    settings.mode,
    `${scene.room.lamp} ${scene.lampLevel}/5`,
  ]
    .join('   /   ')
    .toUpperCase()
  const bars = Array.from(
    { length: count },
    (_, position) =>
      `<rect x="${24 + position * 126}" y="700" width="120" height="5" fill="${position <= index ? '#79dec9' : '#344052'}"/>`
  ).join('')
  return sharp(
    Buffer.from(`<svg width="1806" height="720" xmlns="http://www.w3.org/2000/svg">
    <rect width="100%" height="100%" fill="#101620"/>
    <g font-family="Helvetica Neue, sans-serif" font-weight="bold" fill="#f7f8fa">
      <text x="24" y="52" font-size="38">${title}</text>
      <text x="1782" y="49" text-anchor="end" font-size="23" fill="#c3ccda">${details}</text>
      <g font-size="27" letter-spacing="3" text-anchor="middle">
        <text x="462" y="99">BEFORE</text>
        <text x="1344" y="99" fill="#79dec9">AFTER</text>
      </g>
      <text x="24" y="687" font-size="20" fill="#c3ccda">ROOM LIGHTING   /   METAL</text>
      <text x="1782" y="687" font-size="20" text-anchor="end">${number(index + 1)} / ${number(count)}</text>
    </g>${bars}</svg>`)
  )
    .png()
    .toBuffer()
}

function input(side, name) {
  return [
    '-f',
    'rawvideo',
    '-pixel_format',
    'bgra',
    '-video_size',
    `${side.width}x${side.height}`,
    '-framerate',
    String(fps),
    '-i',
    `${side.directory}/${name}.bgra`,
  ]
}

function ffmpeg(...args) {
  execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], { stdio: 'inherit' })
}

export async function encode(before, after) {
  const clips = []
  for (const [index, shot] of before.shots.entries()) {
    const { name } = shot
    console.log(`Encoding ${name}`)
    const title = `${output}/${name}-slate.png`
    writeFileSync(title, await slate(shot, index, before.shots.length))
    const filter = [
      '[0:v]scale=876:540:flags=neighbor,format=rgb24[left]',
      '[1:v]scale=876:540:flags=neighbor,format=rgb24[right]',
      '[2:v][left]overlay=24:112:format=rgb:shortest=1[first]',
      '[first][right]overlay=906:112:format=rgb:shortest=1,split[video][still]',
      `[still]select=eq(n\\,${fps})[matched]`,
    ].join(';')
    ffmpeg(
      ...input(before, name),
      ...input(after, name),
      '-loop',
      '1',
      '-framerate',
      String(fps),
      '-i',
      title,
      '-filter_complex',
      filter,
      '-map',
      '[video]',
      '-frames:v',
      String(frameCount),
      '-an',
      '-c:v',
      'libx264',
      '-crf',
      '12',
      '-pix_fmt',
      'yuv420p',
      `${output}/${name}.mp4`,
      '-map',
      '[matched]',
      '-frames:v',
      '1',
      '-pix_fmt',
      'rgb24',
      `${output}/${name}.png`
    )
    clips.push(`file '${name}.mp4'`)
  }
  writeFileSync(`${output}/clips.txt`, clips.join('\n'))
  ffmpeg(
    '-f',
    'concat',
    '-i',
    `${output}/clips.txt`,
    '-an',
    '-c',
    'copy',
    '-movflags',
    '+faststart',
    `${output}/lighting.mp4`
  )
  console.log(`Saved ${output}/lighting.mp4 and matched stills`)
}
