# RakeGauge

RakeGauge is a phone-friendly inspection instrument for fine surface defects: scratches, pits, and dents. It uses photometric stereo. The camera stays still. A separate lamp moves. Several photos of the same view, each lit from a different direction, are solved for surface normals, albedo, relative height, and curvature.

It is aimed at electronics refurbishers and small workshops that need a record of damage without an industrial light dome.

## Setup

```bash
npm install
npm test
npm run dev
```

The dev server listens on `http://127.0.0.1:5173`.

```bash
npm run build
npm run preview
```

Regenerate the built-in sample sets with `npm run samples`.

No API keys are required. Processing runs in the browser.

## Capture

Classic photometric stereo is not valid if the phone and its own torch move together, because the camera viewpoint changes. Use this method:

1. Prop the phone so it cannot move. Dim the room.
2. Keep the part still.
3. Hold a second lamp, or a second phone used only as a torch, at about 50 degrees from the surface.
4. Take one photo at each clock position: 12:00, 1:30, 3:00, and so on. Eight frames are the guided default. Four is the minimum.
5. Do not touch the camera between shots. The first frame is shown as a faint overlay so you can see drift.

You can also upload a set and assign the lamp clock position for each frame.

A matte white ball, or a shiny ball, can be marked in the frame. The ball is used only to estimate light direction. It is then filled so its height does not dominate the part.

## What the instrument computes

- Alignment of small translations between frames
- sRGB linearization, then robust photometric stereo with shadow and glare rejection
- Normal, albedo, height, curvature, and local residual maps
- Defect segmentation and measurement of length, half-depth width, and relative depth
- Pass or fail against editable tolerances
- Optional scale calibration from a known length
- An interactive relightable view
- An exportable HTML inspection report
- Comparison against a reference part
- Before and after defect tracking

Without a scale, lengths are in pixels and depth is relative. Photometric stereo integrates slopes, so it does not recover absolute depth on its own. A known length converts pixels to millimetres. Depth in millimetres then assumes the reconstructed slopes are in those same pixel units. It is still an estimate, not a certified gauge reading.

## Sample sets

All built-in sets are physically rendered synthetic captures. They are labeled as renders, not photographs. Each set has eight frames, known light directions, and defects that the pipeline itself must find.

| Set | Purpose |
| --- | --- |
| `anodized-plate` | Scratch, pit, dent, and a printed albedo mark |
| `golden-housing` | Reference part with a shared tooling mark |
| `candidate-housing` | Same part with new damage |
| `before-repair` | Earlier inspection |
| `after-wear` | Lengthened scratch and a new dent |
| `sphere-plate` | Matte reference sphere for light estimation |
| `glossy-plate` | Specular render used to trigger a gloss warning |

## Tests

`npm test` checks that:

- Recovered normals on a smooth synthetic plate stay within 4 degrees mean angular error of the ground truth
- The known scratch, pit, and dent on the defect plate are detected
- A translated frame is aligned back to the reference
- Matte-sphere light directions are recovered within 12 degrees
- Reference comparison and before/after tracking report new or worsened damage
- The built-in anodized-plate sample is processed by the same pipeline and the labeled defects are found

## Limits

- Glossy paint, polished metal, glass, and mirrors violate the matte-surface assumption. Capture notes report glare, clipping, blur, and camera shift.
- Alignment corrects translation only. Rotation or a moved part needs a new capture.
- Clock positions are approximate. A marked sphere is better.
- Sphere-less light estimation is available in the pipeline, but the guided app uses clock positions or a marked sphere.
- Deep, narrow grooves can be shadowed in most frames. Measured depth is then a lower bound.
- Printed marks are reported as texture when they change albedo without matching relief. They are not graded as shape defects.
- This is an inspection aid, not a traceable metrology instrument.

## Ideas taken from other work

The implementation is original. These sources suggested features or checks. No code was copied from them.

- [crack-depth-explorer](https://github.com/elmoussaouioumayma/crack-depth-explorer): linearize phone images, drop shadowed readings, measure defect depth below the local surface, and measure width at half depth.
- [Relief Reader](https://github.com/bosons14/relief-reader): fixed phone, moving torch, optional reference ball, drop shadow and glare, flip relief when raised and sunk are ambiguous. The repository has no license file, so only the published method notes were used.
- [Relight issue 80](https://github.com/cnr-isti-vclab/relight/issues/80): users asked for a sphere-less path because highlight picking fails on textured white areas. RakeGauge keeps clock positions as the fallback and treats sphere-less estimation as the less trusted option.
- [Relight](https://github.com/cnr-isti-vclab/relight): scale calibration and shift alignment when the camera moved a little. Relight itself is LGPL/GPL; only the documented workflow was used.
- [AliceVision lighting calibration](https://github.com/alicevision/AliceVision/blob/e2bf52c8/meshroom/aliceVision/LightingCalibration.py): separate matte-sphere and shiny-sphere light estimation.
- [Stonelight](https://devpost.com/software/stonelight): clock-position capture, a warning when light directions are too similar, and a relightable view.
- [Tomomi Research photometric stereo notes](https://www.tomomi-research.com/en/technology/photometric-stereo) and their public posts on roughness: separate shape from reflectance, and report areal roughness on the residual surface.
- [Omron FH photometric stereo light](https://www.ateg.de/frontend/media/productfilepool/1539861767_Brochure_Vision_Systems_FH_series.pdf): printed characters stay in the texture image, while dents show up as shape.

Industrial rigs from Tomomi Research and Rongcheer, and NACK3D for phone texture capture, are the nearby tools. RakeGauge is aimed at inspection records rather than texture authoring or a fixed factory dome.

## Fonts

IBM Plex Sans and IBM Plex Mono are included under the SIL Open Font License. See `public/fonts/IBM-Plex-LICENSE.txt`.
