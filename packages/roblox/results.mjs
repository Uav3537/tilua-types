// @ts-check
/**
 * The methods whose several results are one object, by the class that declares
 * them: what each result is called, in the order Roblox answers them. Named as
 * Roblox names its own (`RaycastResult.Position`). A method with several
 * results and no names here answers an array.
 *
 * The generator types them from this and the lowering gathers them by it, so
 * regenerate the definitions after a change.
 * @type {Record<string, Record<string, readonly string[]>>}
 */
export const RESULTS = {
    BasePart: { CanSetNetworkOwnership: ["Allowed", "Reason"] },
    CFrame: { ToAxisAngle: ["Axis", "Angle"] },
    Camera: {
        WorldToScreenPoint: ["Position", "OnScreen"],
        WorldToViewportPoint: ["Position", "OnScreen"],
    },
    DataStore: {
        GetVersionAsync: ["Value", "KeyInfo"],
        GetVersionAtTimeAsync: ["Value", "KeyInfo"],
    },
    GlobalDataStore: {
        GetAsync: ["Value", "KeyInfo"],
        IncrementAsync: ["Value", "KeyInfo"],
        RemoveAsync: ["Value", "KeyInfo"],
        UpdateAsync: ["Value", "KeyInfo"],
    },
    GuiService: { GetGuiInset: ["TopLeft", "BottomRight"] },
    Humanoid: { ComputeR15BodyBoundingBox: ["CFrame", "Size"] },
    Model: { GetBoundingBox: ["CFrame", "Size"] },
    OrderedDataStore: {
        GetAsync: ["Value", "KeyInfo"],
        RemoveAsync: ["Value", "KeyInfo"],
        UpdateAsync: ["Value", "KeyInfo"],
    },
    Players: { GetUserThumbnailAsync: ["Content", "IsReady"] },
    SoundService: { GetListener: ["Type", "Value"] },
    TeleportService: {
        GetPlayerPlaceInstanceAsync: ["CurrentInstance", "Error", "PlaceId", "InstanceId"],
        ReserveServer: ["AccessCode", "PrivateServerId"],
        ReserveServerAsync: ["AccessCode", "PrivateServerId"],
    },
    TweenService: { SmoothDamp: ["Value", "Velocity"] },
    UserInputService: { GetDeviceRotation: ["Delta", "CFrame"] },
    WorldRoot: {
        FindPartOnRay: ["Instance", "Position", "Normal", "Material"],
        FindPartOnRayWithIgnoreList: ["Instance", "Position", "Normal", "Material"],
        FindPartOnRayWithWhitelist: ["Instance", "Position", "Normal", "Material"],
    },
}
