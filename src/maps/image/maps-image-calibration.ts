import { Modal, Notice, Setting, type App } from 'obsidian';
import { imagePixelDistance, type ImageMapCalibration, type ImageMapDocument, type MapImageAsset } from './maps-image-model';
import type { MapPoint } from '../maps-model';
import { formatKm } from '../rendering/maps-presentation';

/** Finite arithmetic envelope, independent of generated physical scale rules. */
export const MAX_IMAGE_CALIBRATION_KM = 1e12;
export function imageCalibration(image: MapImageAsset, from: MapPoint, to: MapPoint, distance: number, unit: 'km' | 'm'): ImageMapCalibration {
	const distanceKm = unit === 'm' ? distance / 1000 : distance, pixels = imagePixelDistance(image, from, to), kmPerPixel = distanceKm / pixels;
	if (!Number.isFinite(distanceKm) || distanceKm <= 0 || distanceKm > MAX_IMAGE_CALIBRATION_KM || !Number.isFinite(pixels) || pixels <= 0
		|| !Number.isFinite(kmPerPixel) || kmPerPixel <= 0 || kmPerPixel > MAX_IMAGE_CALIBRATION_KM || ![...from, ...to].every(n => Number.isFinite(n) && n >= 0 && n <= 1)) throw new Error('Draw two different points inside the image and enter a positive supported distance.');
	return { assetId: image.id, sha256: image.sha256, width: image.width, height: image.height, from: [...from], to: [...to], distanceKm, kmPerPixel };
}
export function imagePathLength(doc: ImageMapDocument, points: readonly MapPoint[], available: boolean): number | null {
	const calibration = doc.calibration;
	if (!available || !calibration || calibration.assetId !== doc.image.id || calibration.sha256 !== doc.image.sha256 || calibration.width !== doc.image.width || calibration.height !== doc.image.height) return null;
	const pixels = points.slice(1).reduce((sum, p, i) => sum + imagePixelDistance(doc.image, points[i]!, p), 0), km = pixels * calibration.kmPerPixel;
	return Number.isFinite(km) ? km : null;
}
export function imageMeasurementText(doc: ImageMapDocument, points: readonly MapPoint[], available: boolean): string {
	if (!points.length) return 'Click two points to measure. Escape ends measurement.';
	if (points.length === 1) return 'Click the next point.';
	const km = imagePathLength(doc, points, available);
	return km === null ? `${available ? 'Not calibrated' : 'Calibration requires the verified image'} · ${points.length - 1} drawn segment${points.length === 2 ? '' : 's'}` : `${formatKm(km)} · drawn map-scale distance`;
}
export function requestImageCalibration(app: App, image: MapImageAsset, from: MapPoint, to: MapPoint): Promise<ImageMapCalibration | null> {
	return new Promise(resolve => {
		class Calibration extends Modal {
			private result: ImageMapCalibration | null = null;
			onOpen(): void {
				this.titleEl.setText('Set map scale');
				this.contentEl.createEl('p', { text: 'Enter the distance represented by this ruler line. The map will use one uniform planar scale; perspective and projection distortion are not corrected.' });
				let length = '', unit: 'km' | 'm' = 'km';
				new Setting(this.contentEl).setName('Distance').addText(text => { text.inputEl.type = 'number'; text.inputEl.min = '0'; text.inputEl.step = 'any'; text.onChange(value => { length = value; }); })
					.addDropdown(dropdown => dropdown.addOption('km', 'Kilometres').addOption('m', 'Metres').setValue('km').onChange(value => { if (value === 'km' || value === 'm') unit = value; }));
				new Setting(this.contentEl).addButton(button => button.setButtonText('Cancel').onClick(() => this.close()))
					.addButton(button => button.setButtonText('Apply scale').setCta().onClick(() => { try { this.result = imageCalibration(image, from, to, length.trim() ? Number(length) : NaN, unit); this.close(); } catch (error) { new Notice(error instanceof Error ? error.message : 'Invalid calibration.'); } }));
			}
			onClose(): void { this.contentEl.empty(); resolve(this.result); }
		}
		new Calibration(app).open();
	});
}
