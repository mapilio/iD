import { select as d3_select } from 'd3-selection';
import { fn } from '@vitest/spy';
import { setTimeout } from 'node:timers/promises';
import { mapilioPhotoFrame } from '../../../modules/services/mapilio_photo';

describe('mapilioPhotoFrame', function() {
    const pano = { id: 1, hash: 'c0ffee', filename: 'one.jpg', width: 5760, height: 2880, isPano: true, heading: 90 };
    const flat = { id: 2, hash: 'c0ffee', filename: 'two.jpg', width: 4000, height: 2256, isPano: false, heading: 45 };
    const unknown = { id: 3, hash: 'c0ffee', filename: 'three.jpg', width: NaN, height: NaN, isPano: undefined, heading: 45 };

    let selection, frame, viewers, image, view, show, resize, setOptions;

    const isHidden = () => selection.select('.mapilio-frame').classed('hide');
    const isLoading = () => !selection.select('.photo-spinner').empty();
    const errors = () => selection.selectAll('.photo-error').nodes().map(d => d.textContent);

    beforeEach(async function() {
        viewers = [];
        image = null;
        view = { yaw: 0, pitch: 0, hfov: 100, flat: false };
        show = fn(next => { image = next; return Promise.resolve(); });
        resize = fn();
        setOptions = fn();

        window.mapilio = {
            CoreViewer: class {
                constructor(options) {
                    this.options = options;
                    viewers.push(this);
                }
                on(type, listener) { this[type] = listener; }
                show(...args) { return show(...args); }
                getImage() { return image; }
                getView() { return view; }
                resize() { resize(); }
                setOptions(...args) { setOptions(...args); }
            },
            mapilioSource: fn(options => {
                if (!options.hash) throw new Error('Invalid image');
                return { key: options.hash };
            }),
            mapilioFileUrl: options => `https://example.com/${options.hash}/${options.filename}`
        };

        let onResize;
        const context = { ui: () => ({ photoviewer: { on: (_, listener) => { onResize = listener; } } }) };
        selection = d3_select(document.createElement('div'));
        frame = await mapilioPhotoFrame(context, selection);
        frame.onResize = () => onResize([400, 300]);
    });

    afterEach(function() {
        delete window.mapilio;
    });

    it('creates one viewer when it is first shown', function() {
        expect(viewers.length).toBe(0);
        frame.onResize();

        frame.showPhotoFrame(selection);
        expect(isHidden()).toBe(false);
        frame.hidePhotoFrame(selection);
        expect(isHidden()).toBe(true);
        frame.showPhotoFrame(selection);

        expect(viewers.length).toBe(1);
        expect(viewers[0].options).toMatchObject({ keyboard: false, gesture: 'greedy' });
    });

    it('resizes with the photo viewer', function() {
        frame.showPhotoFrame(selection);
        frame.onResize();
        expect(resize).toHaveBeenCalledOnce();
    });

    it('sets the quality of the photos', function() {
        frame.showPhotoFrame(selection).setQuality('high');
        expect(setOptions).toHaveBeenCalledExactlyOnceWith({ quality: 'high' });
    });

    it('tells if a photo is loaded in high resolution', function() {
        const spy = fn();
        frame.event.on('loaded', spy);
        frame.showPhotoFrame(selection);
        viewers[0].load({ stage: 'base', limited: false });
        expect(spy).not.toHaveBeenCalled();

        viewers[0].load({ stage: 'sharp', limited: true });
        viewers[0].load({ stage: 'sharp', limited: false });
        expect(spy.mock.calls).toEqual([[false], [true]]);
    });

    it('aligns panoramas to the north', function() {
        frame.showPhotoFrame(selection).selectPhoto(pano);
        const [image, options] = show.mock.calls[0];
        expect(image).toEqual({ id: 1, source: { key: 'c0ffee' }, projection: 'equirectangular', bearing: 90 });
        expect(options.keepView).toBeFalsy();
        expect(options.transition).toBe('cut');
        expect(window.mapilio.mapilioSource).toHaveBeenCalledWith({ hash: 'c0ffee', filename: 'one.jpg', width: 5760, height: 2880 });
    });

    it('shows flat photos', function() {
        frame.showPhotoFrame(selection).selectPhoto(flat, true);
        const [image, options] = show.mock.calls[0];
        expect(image).toEqual({ id: 2, source: { key: 'c0ffee' }, projection: 'perspective', bearing: 45 });
        expect(options.keepView).toBe(true);
    });

    it('shows the whole file if the size is unknown', function() {
        frame.showPhotoFrame(selection).selectPhoto(unknown);
        expect(show.mock.calls[0][0]).toEqual({ id: 3, url: 'https://example.com/c0ffee/three.jpg', bearing: 45 });
        expect(window.mapilio.mapilioSource).not.toHaveBeenCalled();
    });

    it('returns the orientation, relative to the photo', async () => {
        const spy = fn();
        frame.event.on('viewerChanged', spy);
        frame.showPhotoFrame(selection).selectPhoto(pano);
        await setTimeout(0);
        view = { yaw: 30, pitch: -10, hfov: 60, flat: false };
        spy.mockClear();
        viewers[0].view();

        expect(spy).toHaveBeenCalledOnce();
        expect(frame.getYaw()).toBe(30);
        expect(frame.getPitch()).toBe(-10);
        expect(frame.getHfov()).toBe(60);
    });

    it('returns no yaw for flat photos', async () => {
        frame.showPhotoFrame(selection).selectPhoto(flat);
        await setTimeout(0);
        view = { yaw: 5, pitch: 0, hfov: 40, flat: true };
        expect(frame.getYaw()).toBe(0);

        frame.selectPhoto(unknown);
        await setTimeout(0);
        expect(frame.getYaw()).toBe(0);
    });

    describe('while another photo is loading', function() {
        const next = { ...pano, id: 4, heading: 120 };
        let loaded;

        beforeEach(async () => {
            frame.showPhotoFrame(selection).selectPhoto(pano);
            await setTimeout(0);
            view.yaw = 40;
            show.mockImplementation(next => new Promise(resolve => {
                loaded = () => { image = next; resolve(); };
            }));
        });

        it('returns no yaw for a photo which is opened afresh', async () => {
            const yaws = [];
            frame.event.on('viewerChanged', () => yaws.push(frame.getYaw()));
            frame.selectPhoto(next);
            expect(yaws).toEqual([0]);

            view.yaw = 1;
            loaded();
            await setTimeout(0);
            expect(yaws).toEqual([0, 1]);
        });

        it('returns the yaw which keeps the direction of view', async () => {
            frame.selectPhoto(next, true);
            expect(next.heading + frame.getYaw()).toBe(pano.heading + 40);

            view.yaw = 50;
            expect(next.heading + frame.getYaw()).toBe(pano.heading + 50);

            view.yaw = 20;
            loaded();
            await setTimeout(0);
            expect(frame.getYaw()).toBe(20);
        });

        it('returns no yaw for flat photos', function() {
            frame.selectPhoto(flat, true);
            expect(frame.getYaw()).toBe(0);
        });

        it('returns no yaw for a photo that can not be loaded', async () => {
            show.mockRejectedValueOnce(new Error('image_unavailable'));
            frame.selectPhoto(next);
            await setTimeout(0);
            expect(frame.getYaw()).toBe(0);
        });
    });

    it('shows a spinner until the photo is loaded', async () => {
        let loaded;
        show.mockReturnValue(new Promise(resolve => { loaded = resolve; }));
        frame.showPhotoFrame(selection).selectPhoto(pano);
        expect(isLoading()).toBe(true);

        loaded();
        await setTimeout(0);
        expect(isLoading()).toBe(false);
        expect(isHidden()).toBe(false);
    });

    it('tells if a photo can not be loaded, in place of the previous one', async () => {
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        frame.showPhotoFrame(selection).selectPhoto(pano);
        await setTimeout(0);

        show.mockRejectedValueOnce(new Error('image_unavailable'));
        frame.selectPhoto(flat);
        await setTimeout(0);
        expect(isHidden()).toBe(true);
        expect(isLoading()).toBe(false);
        expect(errors()).toEqual(['This photo could not be loaded.']);
        expect(consoleError).toHaveBeenCalledOnce();

        frame.showPhotoFrame(selection).selectPhoto({ ...pano, hash: '' });
        expect(errors()).toEqual([]);
        await setTimeout(0);
        expect(isHidden()).toBe(true);
        expect(errors().length).toBe(1);

        frame.showPhotoFrame(selection).selectPhoto(pano);
        await setTimeout(0);
        expect(isHidden()).toBe(false);
        expect(errors()).toEqual([]);
        consoleError.mockRestore();
    });

    it('ignores the failure of a photo that is no longer selected', async () => {
        show.mockRejectedValueOnce(new Error('superseded'));
        show.mockReturnValueOnce(new Promise(() => {}));
        frame.showPhotoFrame(selection).selectPhoto(pano).selectPhoto(pano);
        await setTimeout(0);
        expect(isHidden()).toBe(false);
        expect(isLoading()).toBe(true);
        expect(errors()).toEqual([]);
    });
});
