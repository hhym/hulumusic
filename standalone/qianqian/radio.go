package qianqian

/* 网络电台：直接沿用千千静听插件里的那批公开直播源。
   这些是「真·网络收音机」，流是无限的，播的是当前正在放的内容。 */

type Station struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Desc   string `json:"desc"`
	Logo   string `json:"logo"`
	URL    string `json:"url"`
	Region string `json:"region"`
}

const somafmImg = "https://somafm.com/img3/"

// radioStations 故意留空：内置这 11 个台已整体删除（用户反馈这些不是插件
// 里的内容，和插件自带的电台重复）。现在电台只可能来自插件，见前端
// mygoProbeRadio 探测到的 browse 页；Go 侧不再塞死数据。
var radioStations = []Station{}

func stationByID(id string) *Station {
	for i := range radioStations {
		if radioStations[i].ID == id {
			return &radioStations[i]
		}
	}
	return nil
}

// Stations 返回电台列表
func (a *App) Stations() []Station {
	return radioStations
}
