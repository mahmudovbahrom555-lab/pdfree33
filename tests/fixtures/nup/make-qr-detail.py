# SPDX-License-Identifier: AGPL-3.0-only
# Synthetic QR for nup.e2e.mjs. Requires Python qrcode + Pillow; never run in
# the app. 792×792 pixels on a 22 mm OFD image tests the native-detail path.
from pathlib import Path
import qrcode

qr = qrcode.QRCode(version=2, error_correction=qrcode.constants.ERROR_CORRECT_M,
                   box_size=24, border=4)
qr.add_data('PDFREE-QR-DETAIL-26')
qr.make(fit=False)
qr.make_image().save(Path(__file__).with_name('qr-detail.png'))
