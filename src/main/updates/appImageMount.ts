const unescapeField = (field: string) => field.replace(/\\([0-7]{3})/gu, (_, octal: string) => String.fromCharCode(parseInt(octal, 8)));

// The Type 2 runtime leaves the mounted directory open on fd 1023. Match
// that mount ID, its source and the FUSE owner, including paths with spaces.
export function appImageMount(mountInfo: string, fdInfo: string, mount: string, fileName: string, uid: number) {
  const id = /^mnt_id:\s*(\d+)$/mu.exec(fdInfo)?.[1];
  if (!id) return;
  const matches = mountInfo.split('\n').map(line => line.split(' ')).filter(fields => {
    const split = fields.indexOf('-');
    return split > 5 && unescapeField(fields[split + 1] ?? '') === 'fuse.' + fileName
      && unescapeField(fields[split + 2] ?? '') === fileName && fields[split + 3]?.split(',').includes('user_id=' + uid);
  });
  const image = matches.find(fields => fields[0] === id && fields[3] === '/' && unescapeField(fields[4]!) === mount
    && fields[5]?.split(',').includes('ro'));
  const connection = image?.[2]?.match(/^0:(\d+)$/u)?.[1];
  if (connection) return { connection, unique: matches.length === 1 };
}
