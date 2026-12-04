# SPDX-License-Identifier: AGPL-3.0-only
# Builds fapiao.ofd (tests/e2e/nup.e2e.mjs, tests/ofdRender.test.js): a made-up
# e-invoice in OFD (GB/T 33190), with what real invoice OFDs have —
# a background template (the frame), fonts named and not embedded (楷体,
# 宋体, Courier New), DeltaX in "g N v" form, two TextCode in one TextObject,
# a PNG image placed by its CTM, an annotation whose image sits relative to
# its Appearance, and the seal (发票专用章) as an OFD inside the signature's
# SignedValue.dat (DER, SES_ESPictrueInfo-like). Every name and number is
# invented. Run: python3 make-ofd-invoice.py   (needs Pillow)
import io, struct, zipfile, zlib
from PIL import Image, ImageDraw

NS = 'xmlns:ofd="http://www.ofdspec.org/2016"'

def png(w, h, draw):
    im = Image.new('RGB', (w, h), 'white'); draw(ImageDraw.Draw(im))
    b = io.BytesIO(); im.save(b, 'PNG'); return b.getvalue()

def der(tag, body):
    n = len(body)
    if n < 0x80: head = bytes([n])
    elif n < 0x100: head = bytes([0x81, n])
    elif n < 0x10000: head = bytes([0x82, n >> 8, n & 0xFF])
    else: head = bytes([0x83, n >> 16, (n >> 8) & 0xFF, n & 0xFF])
    return bytes([tag]) + head + body

def zipped(files):
    b = io.BytesIO()
    with zipfile.ZipFile(b, 'w', zipfile.ZIP_DEFLATED) as z:
        for name, data in files.items(): z.writestr(name, data)
    return b.getvalue()

# the seal: a red ellipse and its text, an OFD of its own (40 × 30 mm)
seal = zipped({
    'OFD.xml': f'<?xml version="1.0" encoding="UTF-8"?><ofd:OFD {NS} Version="1.1" DocType="OFD"><ofd:DocBody><ofd:DocInfo><ofd:DocID>seal</ofd:DocID></ofd:DocInfo><ofd:DocRoot>Doc_0/Document.xml</ofd:DocRoot></ofd:DocBody></ofd:OFD>',
    'Doc_0/Document.xml': f'<?xml version="1.0" encoding="UTF-8"?><ofd:Document {NS}><ofd:CommonData><ofd:MaxUnitID>9</ofd:MaxUnitID><ofd:PageArea><ofd:PhysicalBox>0 0 40 30</ofd:PhysicalBox></ofd:PageArea><ofd:PublicRes>PublicRes.xml</ofd:PublicRes></ofd:CommonData><ofd:Pages><ofd:Page ID="1" BaseLoc="Pages/Page_0/Content.xml"/></ofd:Pages></ofd:Document>',
    'Doc_0/PublicRes.xml': f'<?xml version="1.0" encoding="UTF-8"?><ofd:Res {NS} BaseLoc="Res"><ofd:Fonts><ofd:Font ID="2" FontName="宋体" FamilyName="宋体"/></ofd:Fonts></ofd:Res>',
    'Doc_0/Pages/Page_0/Content.xml': f'<?xml version="1.0" encoding="UTF-8"?><ofd:Page {NS}><ofd:Content><ofd:Layer ID="3">'
        '<ofd:PathObject ID="4" Boundary="0 0 40 30" LineWidth="1.2"><ofd:StrokeColor Value="230 0 0"/><ofd:AbbreviatedData>M 2 15 A 18 13 0 1 1 38 15 A 18 13 0 1 1 2 15 C</ofd:AbbreviatedData></ofd:PathObject>'
        '<ofd:TextObject ID="5" Boundary="6 11 28 8" Font="2" Size="4"><ofd:FillColor Value="230 0 0"/><ofd:TextCode X="0" Y="5" DeltaX="g 6 4.5">发票专用章测</ofd:TextCode></ofd:TextObject>'
        '</ofd:Layer></ofd:Content></ofd:Page>',
})
picture = der(0x30, der(0x16, b'ofd') + der(0x04, seal) + der(0x02, b'\x28') + der(0x02, b'\x1e'))
signed_value = der(0x30, der(0x30, der(0x02, b'\x04') + der(0x30, der(0x16, b'ESID-TEST') + picture)) + der(0x03, b'\x00' + b'\x11' * 64))

qr = png(120, 120, lambda d: ([d.rectangle([x * 12, y * 12, x * 12 + 11, y * 12 + 11], fill='black') for x in range(10) for y in range(10) if (x * 7 + y * 3) % 5 < 2], d.rectangle([0, 0, 35, 35], outline='black', width=6)))
stamp = png(80, 40, lambda d: d.rectangle([4, 4, 75, 35], outline=(0, 60, 200), width=4))

content = (
    f'<?xml version="1.0" encoding="UTF-8"?><ofd:Page {NS}><ofd:Template TemplateID="2" ZOrder="Background"/><ofd:Content><ofd:Layer ID="10">'
    # title in 楷体, its own brown colour
    '<ofd:TextObject ID="11" Boundary="60 6 90 9" Font="20" Size="7"><ofd:FillColor Value="156 82 35"/><ofd:TextCode X="0" Y="7" DeltaX="g 8 8.5">电子发票普通发票</ofd:TextCode></ofd:TextObject>'
    # two TextCode in one TextObject, each its own X/Y
    '<ofd:TextObject ID="12" Boundary="22 32 90 12" Font="21" Size="3.5"><ofd:TextCode X="0" Y="4" DeltaX="g 8 3.5">测试科技有限公司</ofd:TextCode><ofd:TextCode X="0" Y="10" DeltaX="g 17 2.54">91110000TEST0001X</ofd:TextCode></ofd:TextObject>'
    # amounts in Courier New
    '<ofd:TextObject ID="13" Boundary="150 100 40 6" Font="22" Size="4.2"><ofd:TextCode X="0" Y="4.5" DeltaX="g 7 2.54">¥526.00</ofd:TextCode></ofd:TextObject>'
    # the QR code, an image placed by its CTM
    '<ofd:ImageObject ID="14" Boundary="10 6 22 22" CTM="22 0 0 22 0 0" ResourceID="30"/>'
    '</ofd:Layer></ofd:Content></ofd:Page>')
template = (
    f'<?xml version="1.0" encoding="UTF-8"?><ofd:Page {NS}><ofd:Content><ofd:Layer ID="40">'
    '<ofd:PathObject ID="41" Boundary="5 30 200 100" LineWidth="0.5"><ofd:StrokeColor Value="156 82 35"/><ofd:AbbreviatedData>M 0 0 L 200 0 L 200 100 L 0 100 C M 0 50 L 200 50</ofd:AbbreviatedData></ofd:PathObject>'
    '<ofd:TextObject ID="42" Boundary="8 33 14 6" Font="21" Size="3.2"><ofd:FillColor Value="156 82 35"/><ofd:TextCode X="0" Y="4" DeltaX="g 3 3.4">购买方</ofd:TextCode></ofd:TextObject>'
    '</ofd:Layer></ofd:Content></ofd:Page>')

files = {
    'OFD.xml': f'<?xml version="1.0" encoding="UTF-8"?><ofd:OFD {NS} Version="1.1" DocType="OFD"><ofd:DocBody><ofd:DocInfo><ofd:DocID>test</ofd:DocID></ofd:DocInfo><ofd:DocRoot>Doc_0/Document.xml</ofd:DocRoot><ofd:Signatures>Doc_0/Signs/Signatures.xml</ofd:Signatures></ofd:DocBody></ofd:OFD>',
    'Doc_0/Document.xml': f'<?xml version="1.0" encoding="UTF-8"?><ofd:Document {NS}><ofd:CommonData><ofd:MaxUnitID>99</ofd:MaxUnitID><ofd:TemplatePage ID="2" BaseLoc="Tpls/Tpl_0/Content.xml"/><ofd:PageArea><ofd:PhysicalBox>0 0 210 140</ofd:PhysicalBox></ofd:PageArea><ofd:PublicRes>PublicRes.xml</ofd:PublicRes><ofd:DocumentRes>DocumentRes.xml</ofd:DocumentRes></ofd:CommonData><ofd:Pages><ofd:Page ID="1" BaseLoc="Pages/Page_0/Content.xml"/></ofd:Pages><ofd:Annotations>Annots/Annotations.xml</ofd:Annotations></ofd:Document>',
    'Doc_0/PublicRes.xml': f'<?xml version="1.0" encoding="UTF-8"?><ofd:Res {NS} BaseLoc="Res"><ofd:Fonts><ofd:Font ID="20" FontName="楷体" FamilyName="楷体"/><ofd:Font ID="21" FontName="宋体" FamilyName="宋体"/><ofd:Font ID="22" FontName="Courier New" FamilyName="Courier New"/></ofd:Fonts></ofd:Res>',
    'Doc_0/DocumentRes.xml': f'<?xml version="1.0" encoding="UTF-8"?><ofd:Res {NS} BaseLoc="Res"><ofd:MultiMedias><ofd:MultiMedia ID="30" Type="Image" Format="PNG"><ofd:MediaFile>qr.png</ofd:MediaFile></ofd:MultiMedia><ofd:MultiMedia ID="31" Type="Image" Format="PNG"><ofd:MediaFile>stamp.png</ofd:MediaFile></ofd:MultiMedia></ofd:MultiMedias></ofd:Res>',
    'Doc_0/Res/qr.png': qr,
    'Doc_0/Res/stamp.png': stamp,
    'Doc_0/Pages/Page_0/Content.xml': content,
    'Doc_0/Tpls/Tpl_0/Content.xml': template,
    'Doc_0/Annots/Annotations.xml': f'<?xml version="1.0" encoding="UTF-8"?><ofd:Annotations {NS}><ofd:Page PageID="1"><ofd:FileLoc>Page_0/Annotation.xml</ofd:FileLoc></ofd:Page></ofd:Annotations>',
    # the annotation's image at (0,0) of its Appearance — which is at (150, 112)
    'Doc_0/Annots/Page_0/Annotation.xml': f'<?xml version="1.0" encoding="UTF-8"?><ofd:PageAnnot {NS}><ofd:Annot ID="50" Type="Stamp"><ofd:Appearance Boundary="150 112 20 10"><ofd:ImageObject ID="51" Boundary="0 0 20 10" CTM="20 0 0 10 0 0" ResourceID="31"/></ofd:Appearance></ofd:Annot></ofd:PageAnnot>',
    'Doc_0/Signs/Signatures.xml': f'<?xml version="1.0" encoding="UTF-8"?><ofd:Signatures {NS}><ofd:MaxSignId>1</ofd:MaxSignId><ofd:Signature ID="1" BaseLoc="/Doc_0/Signs/Sign_0/Signature.xml"/></ofd:Signatures>',
    'Doc_0/Signs/Sign_0/Signature.xml': f'<?xml version="1.0" encoding="UTF-8"?><ofd:Signature {NS}><ofd:SignedInfo><ofd:StampAnnot ID="1" PageRef="1" Boundary="90 6 40 30"/></ofd:SignedInfo><ofd:SignedValue>/Doc_0/Signs/Sign_0/SignedValue.dat</ofd:SignedValue></ofd:Signature>',
    'Doc_0/Signs/Sign_0/SignedValue.dat': signed_value,
}
open('fapiao.ofd', 'wb').write(zipped(files))
print('fapiao.ofd', len(zipped(files)), 'bytes')
