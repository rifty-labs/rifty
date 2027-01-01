const sharp = require('sharp');
(async () => {
  const png = await sharp({ create: { width: 8, height: 4, channels: 3, background: 'red' } })
    .png()
    .toBuffer();
  const { width, height, format } = await sharp(png).resize(4).metadata();
  if (format !== 'png' || width !== 8 || height !== 4)
    throw new Error(`wrong answer ${format} ${width}x${height}`);
  console.log(`WORKS a png of ${png.length} bytes`);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
