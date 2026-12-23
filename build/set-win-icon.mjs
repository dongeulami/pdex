// Sets the icon and version info of the Windows exe without wine.
import fs from 'fs';
import * as ResEdit from 'resedit';
const ver = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url))).version.split('.').map(Number);
const [exePath, icoPath] = process.argv.slice(2);
const exe = ResEdit.NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
const res = ResEdit.NtExecutableResource.from(exe);
const ico = ResEdit.Data.IconFile.from(fs.readFileSync(icoPath));
ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, 1, 1033, ico.icons.map((i) => i.data));
const vi = ResEdit.Resource.VersionInfo.fromEntries(res.entries)[0];
if (vi) {
  vi.setStringValues({ lang: 1033, codepage: 1200 }, { ProductName: 'pdex', FileDescription: 'pdex', CompanyName: 'dongeulami', OriginalFilename: 'pdex.exe', InternalName: 'pdex' });
  vi.removeStringValue({ lang: 1033, codepage: 1200 }, 'LegalCopyright');
  vi.setFileVersion(ver[0], ver[1], ver[2], 0, 1033); vi.setProductVersion(ver[0], ver[1], ver[2], 0, 1033);
  vi.outputToResourceEntries(res.entries);
}
res.outputResource(exe);
fs.writeFileSync(exePath, Buffer.from(exe.generate()));
console.log('icon set on', exePath);
