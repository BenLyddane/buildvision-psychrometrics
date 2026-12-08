# Hot gas reheat coil asset

Asset: [hot-gas-reheat-coil.webp](../../public/assets/processes/hot-gas-reheat-coil.webp).

Created with the built-in imagegen tool, using the existing cooling coil as an edit reference. Converted the generated image to a 640-pixel-wide WebP with cwebp at quality 88 for the process workspace.

The cooling preset identifies the sensible reheat step with `heat_source: "hot_gas_reheat"`. This designation persists through recipe edits and unit conversions. Generic sensible heating retains its existing illustration.

Johnson Controls describes HGRH as a refrigerant coil downstream of the DX evaporator that adds sensible heat to supply air: [Series 100 engineering guide, page 44](https://docs.johnsoncontrols.com/ductedsystems/api/khub/documents/MzYJbZ4xNv4ugCAMHfbjaw/content#page=44).

## Generation prompt

Use case: precise-object-edit. Asset type: HVAC equipment illustration for a psychrometric calculator. Edit target: the supplied cooling-coil.webp. Replace this cooling coil with a hot gas reheat coil (HGRH), matching the existing photorealistic catalog render, three-quarter viewpoint, horizontal 3:2 composition, galvanized rectangular frame, dense silver aluminum fins, copper refrigerant tubing and white background. It must look like a finned refrigerant heat exchanger. Remove the bottom condensate drain pan and drain fitting, using a simple narrow frame rail instead. Include an oversized copper hot-gas inlet connection and a smaller copper refrigerant outlet on the left edge with visible copper return bends. Keep the full component centered and fully visible, same scale and soft studio shadow. No electric heating elements, glowing wires, electrical terminal enclosure, flames, red-hot surfaces, text, labels, arrows, brand logos, or watermark.
