import { select as d3_select } from 'd3-selection';
import { dispatch as d3_dispatch } from 'd3-dispatch';
import { fn } from '@vitest/spy';
import { pannellumPhotoFrame } from '../../../modules/services/pannellum_photo';
import { planePhotoFrame } from '../../../modules/services/plane_photo';

describe('photo frames', function() {
    let context, resize, viewerSize, first, second;

    beforeEach(function() {
        resize = d3_dispatch('resize');
        viewerSize = [320, 240];
        context = {
            ui: () => ({ photoviewer: { on: (...args) => resize.on(...args), viewerSize: () => viewerSize } })
        };
        first = d3_select(document.createElement('div'));
        second = d3_select(document.createElement('div'));
    });

    describe('pannellumPhotoFrame', function() {
        afterEach(function() {
            delete window.pannellum;
        });

        it('gives every service its own viewer', async () => {
            const viewers = {};
            window.pannellum = {
                viewer: id => {
                    viewers[id] = { on: () => viewers[id], resize: fn() };
                    return viewers[id];
                }
            };
            await pannellumPhotoFrame(context, first);
            await new Promise(resolve => { setTimeout(resolve, 2); });
            await pannellumPhotoFrame(context, second);

            const ids = [first, second].map(d => d.select('.pannellum-frame').attr('id'));
            expect(Object.keys(viewers)).toEqual(ids);

            resize.call('resize');
            expect(viewers[ids[0]].resize).toHaveBeenCalledOnce();
            expect(viewers[ids[1]].resize).toHaveBeenCalledOnce();
        });
    });

    describe('planePhotoFrame', function() {
        it('fits a photo that was selected before the viewer is visible', async () => {
            const frame = await planePhotoFrame(context, first);
            viewerSize = [-10, -10];
            frame.showPhotoFrame(first).selectPhoto({ image_path: 'photo.jpg' });

            viewerSize = [320, 240];
            const photo = first.select('img').node();
            Object.defineProperties(photo, { naturalWidth: { value: 640 }, naturalHeight: { value: 480 } });
            photo.dispatchEvent(new Event('load'));
            await Promise.resolve();

            expect(first.select('.plane-frame').style('transform')).toContain('scale(0.5)');
        });
    });
});
